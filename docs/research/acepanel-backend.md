# AcePanel backend study: lessons for Armilore

Read-only study. No repository files were modified; this is the only file written.

- AcePanel: `d:\Projects\Github\acepanel`, HEAD `13b1c30`. Go, go-chi, GORM on SQLite, Wire. The working tree had uncommitted local changes before this study (among others `internal/biz/app.go`, `internal/data/app.go`, `internal/biz/setting.go`, `pkg/io/path.go`, and untracked `pkg/docker/engine.go`, `pkg/docker/packages.go`); the notes describe the working tree as read.
- Armilore: `d:\Projects\Github\armilore`, HEAD `cb50c51` ("feat: add transactional Nginx website config apply"). Uncommitted changes exist only under `web/` and root files; `src/` matches HEAD.
- Appstore: `d:\Projects\Github\armilore-appstore`, working tree with many untracked files (`apps/`, `cmd/`, `internal/`); the notes cite the files as found on disk.

Citation prefixes used below:

- `ace:` path inside the AcePanel repo, e.g. `ace:internal/taskqueue/runner.go Runner.execute`.
- `arm:` path inside the Armilore repo, e.g. `arm:src/handlers/apps.rs run_task`.
- `store:` path inside the appstore repo.
- Line numbers are given where they were read directly (`file:123`). Function names are always given.

One caveat applies to everything copied from AcePanel. Its contributor guide says it deliberately does not defend against command injection, SQL injection or upload abuse, because every panel user is a server administrator (`ace:AGENTS.md`, section "协作约定"). AcePanel also has no roles: `UserService.Info` always returns `role: ["admin"]` (`ace:internal/service/user.go Info`). Armilore has `admin`/`operator`/`viewer` roles and read/admin tokens, so every AcePanel pattern that builds shell strings must be re-checked before it is ported.

---

## 0. Short summary

AcePanel is a mature panel. Its strongest parts are worth porting in spirit:

1. A declarative route table that carries auth level, rate limit and API docs per endpoint.
2. A single-worker, DB-backed task queue with per-task log files, dedupe keys, cancel with cleanup, zombie recovery and graceful shutdown.
3. A web-server "dialect" abstraction (`Dialect` + `Vhost` interfaces) with nginx/apache/caddy/openlitespeed implementations, per-site fragment files, and `test` before `reload` with backups in the risky paths.
4. A full ACME stack (HTTP-01 and DNS-01 with CNAME alias, ACME ARI renewal, deploy hooks, discard-on-failure).
5. Many small safety habits: validate certificates before writing, `context.WithoutCancel` once files are on disk, `.partial` then rename for uploads and backups, confirm-or-rollback timer for network changes, secrets encrypted at rest with an app key, trusted-proxy client IP with IPv6 /64 buckets.

Armilore is already stricter than AcePanel in several places: atomic fsync'd writes, rollback on `nginx -t`/reload failure for every site apply, a process-wide website lock, input validation for everything rendered into nginx, argv-based process execution with secrets over stdin, roles, a file editor with revision checks and a recovery bin, and verified SQLite snapshots.

The highest-value gaps are: certificate/PEM validation (a bad upload can brick HTTPS startup), lockout-recovery CLI commands, an nginx catch-all default server (disabled sites currently fall through to another site), using the appstore `driver` block instead of hard-coded paths, task-runner hardening (global serialization, process-group kill, streamed logs, cancel), versioned migrations, and API tokens bound to their owner.

---

## 1. Architecture

### 1.1 Layers and dependency flow

The documented flow is `route → service → biz ← data` (`ace:AGENTS.md`, "后端架构"):

| Layer | Role | Example |
| --- | --- | --- |
| `internal/route` | Route table. One `Endpoint` per API with method, path, handler, summary, tags, OpenAPI description, `Public`, `Throttle`. | `ace:internal/route/route.go Endpoint, NewEndpoints, HTTP, PublicPaths, SpecJSON` |
| `internal/service` | HTTP glue only: bind/validate, call biz, shape the response, log read operations. | `ace:internal/service/website.go WebsiteService.Create` |
| `internal/request` + `internal/rule` | Request structs with validation tags, custom rules. | `ace:internal/request/website.go WebsiteCreate`, `ace:internal/rule/*.go` |
| `internal/biz` | Domain models (GORM structs), `XxxRepo` interfaces, `XxxUsecase` with business rules and operation logs for mutations. | `ace:internal/biz/website.go WebsiteRepo, WebsiteUsecase` |
| `internal/data` | Repo implementations: database, files, system commands. | `ace:internal/data/website.go websiteRepo` |
| `internal/apps/<slug>` | Built-in sub-apps (nginx, mysql, redis, ...) implementing `types.App{Route(chi.Router); Status(ctx) string}`. | `ace:pkg/types/app.go App`, `ace:internal/apps/nginx/app.go App.Route` |
| `pkg/*` | Panel-independent libraries: webserver, acme, firewall, storage, shell, io, ssh, cert, clientip, ... | `ace:pkg/webserver/webserver.go` |

Wiring uses Wire (`ace:cmd/ace/wire.go initAce`; generated `cmd/ace/wire_gen.go`, 26 KB). Sub-apps are registered in `ace:internal/bootstrap/apps.go NewLoader` and mounted under `/api/apps/<slug>` by `ace:pkg/apploader/apploader.go Loader.Register`, where the slug is the Go package name (`getSlug`).

The layering is not pure. `biz` imports `internal/request` types (`ace:internal/biz/website.go` uses `request.WebsiteCreate`) and calls `pkg/webserver` directly (`ace:internal/biz/cert.go CertUsecase.prepareChallenge`). The operator id travels as `context.WithValue(ctx, "user_id", id)` with a string key (`ace:internal/middleware/must_login.go`, read by `ace:internal/biz/helper.go OperatorID`).

**For Rust/Axum:** keep the separation, drop the ceremony. A practical shape is `routes` (table) → `api` handlers (extract, validate, respond) → `domain` services (rules + audit) → `infra` (SQLite repos, filesystem, processes) and `drivers` (web-server dialects). Use traits only where tests need fakes. No DI framework is needed; an `AppState` holding `Arc` services is enough. Use a typed request extension (`Extension<Principal>`) instead of a string context key.

### 1.2 How an endpoint is declared

**Route table.** Each module returns `Endpoints` (`ace:internal/route/website.go WebsiteRoutes`). `HTTP()` registers them and wraps throttled ones with `middleware.Throttle(conf, tokens, interval)` (`ace:internal/route/route.go HTTP`). `PublicPaths()` collects `Public: true` paths and feeds them to the login middleware as a whitelist (`ace:internal/bootstrap/http.go NewRouter`). Examples: `/api/user/login` is public with 5 requests/minute; `/api/user/key` and `/api/user/is_2fa` 20/minute (`ace:internal/route/user.go UserRoutes`). The throttle is a token bucket per client-IP bucket (`ace:internal/middleware/throttle.go Throttle`, `sethvargo/go-limiter`).

**API docs.** `Describe[Req, Resp]()` registers request/response types with an OpenAPI generator; the spec and a docs page are served only in debug mode at `/openapi.json` and `/docs` (`ace:internal/route/route.go Describe, SpecJSON`; `ace:internal/bootstrap/http.go NewRouter`).

**Binding.** `Bind[T](r)` decodes the JSON body (only for POST/PUT/PATCH/DELETE with `ContentLength > 0`), then query parameters, then URI parameters into one struct; calls an optional `Prepare(r)` hook for defaults; then validates (`ace:internal/service/helper.go Bind`, `ace:internal/request/request.go WithPrepare`, `ace:internal/request/paginate.go Paginate.Prepare`).

**Validation.** `libtnb/validator` with strict `required` (zero values rejected), cross-field rules (`required_if:DB,true`), DB-backed rules `exists:table,col` and `not_exists:table,col` (`ace:internal/rule/exists.go exists.Validate`), and custom rules `cron`, `unix_path`, `ip_cidr`, `password`, `entrance` (`ace:internal/rule/rule.go Rules, FallibleRules`). Field display names for messages come from `ace:internal/request/attributes.go Attributes`; translation packs are chosen by locale in `ace:internal/bootstrap/validator.go NewValidator`. Only the first error is returned (`errs.One()`).

**Response envelope.** Success is `{"msg":"success","data":...}` with HTTP 200 (`ace:internal/service/helper.go Success`). Errors are `{"msg":"..."}` with a status chosen by the handler: 422 for binding/validation, 403 for refused operations (e.g. `protectedPath`), 500 for business errors, and a generic 500 via `ErrorSystem` (`ace:internal/service/helper.go Error, ErrorSystem`). Middleware uses the same shape (`ace:internal/middleware/helper.go abort`). Panics become a JSON 500, except on upgraded WebSocket connections (`ace:internal/middleware/recoverer.go recoverer`). Pagination is `{"total","items"}`; `Paginate[T]` paginates in-memory slices (`ace:internal/service/helper.go Paginate`).

**i18n.** One panel-wide locale from config, loaded with gotext from embedded `.po` files (`ace:internal/bootstrap/t.go NewT`). Every user-visible or logged message is `t.Get("english msgid")` with a literal msgid so extraction works (`ace:AGENTS.md`, "后端约定"). Errors bubbling up from `biz`/`data` are therefore already-localized strings.

**Worth copying:** the route table with per-endpoint metadata (auth level, rate limit, docs); typed request structs validated in one place; a single envelope. In Axum this can be a table of `RouteSpec { method, path, handler, auth: Public|User|Admin, limit: Option<Rate>, doc }` registered by one function, or `utoipa` annotations plus a router builder. Armilore today checks auth by calling `require_auth`/`require_admin` inside every handler (`arm:src/handlers/mod.rs require_auth, require_admin`), so a forgotten call silently makes an endpoint public.

**Not worth copying:** server-side single-locale messages. Armilore already localizes in the SPA per user; return stable error codes with parameters (`{"error":{"code":"website.domain_in_use","params":{...},"message":"..."}}`) and keep English messages for logs.

### 1.3 Auth, session and security middleware

Global chain, in order (`ace:internal/middleware/middleware.go Middlewares.Globals`):

1. `recoverer` (panic → JSON 500).
2. `httplog` request log to `panel/storage/logs/http.log`, rotated at 10 MB or daily, 30 days, mode 0600; 404/405 skipped; bodies logged only in debug when `X-Debug-Request`/`X-Debug-Response` headers are present (`NewMiddlewares`).
3. Response compression.
4. `status`: 503 while the panel is upgrading (`ace:internal/middleware/status.go`, `ace:internal/app/global.go Status`).
5. `crossOrigin`: Go's `http.NewCrossOriginProtection` (Sec-Fetch-Site/Origin), exempting public webhook/download paths (`ace:internal/middleware/cross_origin.go`).
6. `entrance` (below).
7. `mustLogin` (below).
8. `mustInstall`: `/api/website*` needs an installed web server app, `/api/container*` needs docker or podman, `/api/apps/<slug>` needs that app (`ace:internal/middleware/must_install.go`).

**Entrance** (`ace:internal/middleware/entrance.go entrance`):

- Enforces optional bind domain (Host, punycode-decoded), bind IP (client IP through trusted proxies) and bind User-Agent lists.
- Visiting `/<entrance>` sets cookie `ace_entrance` = `"<unix-expiry>." + hex(HMAC-SHA256(appKey, "entrance\n"+entrance+"\n"+unix))` and redirects to `/login` (`entrancePass`). After that the SPA lives at `/`, and every non-public request needs a valid, unexpired cookie, renewed once less than half the TTL remains (`entranceExpires`).
- Requests with an `Authorization` header may call `/<entrance>/api/...` directly; the prefix is stripped (`trimEntranceAPIPath`).
- Wrong-entrance response is configurable: drop the TCP connection via hijack, a fake nginx 404 page, or a 418 page (`AbortEntrance`).

**Login check** (`ace:internal/middleware/must_login.go mustLogin`):

- Non-`/api` paths and whitelisted public endpoints pass.
- `Authorization` header → HMAC-signed API token (`UserTokenRepo.ValidateReq`); the body is capped at 32 MiB because the signature covers it; tokens are refused on `/api/ws*`.
- Otherwise cookie `ace_session` → `UserSessionRepo.Authenticate(token, clientIP)`; on success the cookie is re-issued (sliding expiry) and the user id goes into the request context.

**Sessions** (`ace:internal/data/user_session.go`): 32 random bytes, hex; only the SHA-256 is stored (`hash`). `LastActiveAt` defines an idle timeout equal to `session.lifetime` (default 120 minutes, `ace:pkg/config/config.go SessionConfig.TTL`) and is written at most once per minute (`Authenticate`). "Safe login" binds the session to the login IP and deletes it when the IP changes; it is only enabled when the panel is not on HTTPS (`ace:internal/service/user.go Login`). Expired sessions are purged hourly (`ace:internal/job/user_session_clean.go`, spec `0 * * * *`). Password changes delete the user's sessions in the same transaction (`ace:internal/data/user.go userRepo.UpdatePassword`).

**Cookies:** HttpOnly, SameSite=Lax, `Secure` only when the connection is TLS (`ace:pkg/cookie/cookie.go Set`).

**Client IP:** `clientip.FromRequest` walks the configured header right-to-left while the current hop is trusted; loopback and private ranges are always trusted, plus `http.trusted_proxies` (`ace:pkg/clientip/clientip.go FromRequest, isTrusted`). Counters use `Bucket()`, which groups IPv6 by /64.

Details of login protection, 2FA, tokens and passkeys are in section 3j.

### 1.4 Operation logging

There is no audit table. Operation logs are structured `slog` JSON lines in `panel/storage/logs/app.log`, rotated at 10 MB or midnight, kept 30 days, mode 0600 (`ace:internal/bootstrap/logger.go NewLogger`). Conventions (`ace:AGENTS.md`, "后端约定"):

- Mutations are logged in `biz` after they succeed; reads (lists, details, config views) are logged in `service`.
- Destructive actions (delete, clear, uninstall) log at `Warn`.
- Required attributes: `type` (an `OperationType*` constant from `ace:internal/biz/log.go`) and `operator_id` (0 for background jobs); other attributes are snake_case; passwords, keys and tokens are never logged.
- Example: `ace:internal/biz/website.go WebsiteUsecase.Create` logs `website created` with id, name, type, domains, path, db flags.
- Remote URLs are logged without query and userinfo because they can carry tokens (`ace:internal/service/file.go RemoteDownload`).

The log viewer reads the current file and rotated archives for a given date, newest first, filters by level and keyword, and joins operator names from the users table (`ace:internal/data/log.go logRepo.List, files, parseLine, fillOperatorNames`). Cleaning deletes archives up to a date and truncates the current file (`logRepo.Clean`). Failed logins are logged at `Warn` (`ace:internal/service/user.go loginFailed`).

**For Armilore:** the SQLite `operation_logs` table (`arm:src/db.rs Database::log_operation`) is easier to query than log files and should stay. Adopt the conventions: log after success with a status, log failures too, log reads of sensitive data, never log secrets, record the auth type, and add retention plus filters.

### 1.5 Task queue (background jobs with logs)

Implementation: `ace:internal/taskqueue/runner.go Runner`; model and repo: `ace:internal/biz/task.go Task`, `ace:internal/data/task.go taskRepo`.

- **Model:** `Task{ID, Key, Name, Status, Shell, CancelShell, Log, CreatedAt, UpdatedAt}`. Statuses: `waiting`, `running`, `finished`, `failed`, `canceled`. `Key` is a language-neutral dedupe key such as `app:nginx`, `compress:<file>`, `download:<path>`.
- **Enqueue:** `taskRepo.Push` refuses a task when another task with the same `Key` is waiting or running, inserts it, then calls `runner.Notify()` (non-blocking send on a 1-slot channel).
- **Worker:** one goroutine. At start it marks leftover `running` tasks `failed` (`clearZombie`), then drains on every notify or every 2 s (`Run`, `drain`). `processNext` takes the oldest `waiting` task. Concurrency is exactly one task at a time.
- **Claim:** `UPDATE ... SET status='running', log=<file> WHERE status='waiting'`; zero affected rows means someone else changed it, skip (`execute`).
- **Execution:** `bash -c <shell>` with stdout and stderr appended to `panel/storage/logs/task/<id>.log` (directory 0700) (`ace:pkg/shell/exec.go ExecWithLog, execWithLog`). Every command runs in its own process group; cancellation sends `SIGKILL` to the whole group and waits up to 3 s for pipes to close (`ace:pkg/shell/exec.go Command`: `Setpgid`, `Cancel = kill(-pid)`, `WaitDelay`).
- **Cancel:** `taskRepo.Cancel` atomically flips `waiting → canceled`; for `running` it calls `Runner.Cancel(id)`, which cancels the task context. A watcher goroutine also cancels the task if its DB status stops being `running` (`watch`). After a cancel the optional `CancelShell` runs with a 30 s timeout and appends to the same log (`runCancelShell`), e.g. removing a half-written archive (`ace:internal/service/file.go Compress`).
- **Failure:** status `failed` plus a `task_failed` notification with task name, log path and error. When the command fails, the runner waits up to 200 ms for the task context to be cancelled; if it is (shutdown or user cancel), the status is `canceled` instead and no notification is sent.
- **Shutdown:** the runner context is cancelled and `Runner.Wait` waits for the worker within the 30 s shutdown budget (`ace:internal/app/ace.go Ace.Run`).
- **Reads:** list (paged), active list, batch query by ids, detail (`ace:internal/service/task.go`). Live output is read by the frontend through the generic follow WebSocket (`tail -F` on the log file, `ace:internal/service/ws.go WsService.Follow`). `Delete` refuses active tasks and removes the log file (`taskRepo.Delete`).
- **Other uses of "is a task running":** restart-requiring settings changes and panel auto-update are refused while a task is waiting or running (`ace:internal/biz/setting.go SettingUsecase.UpdatePanel`, `ace:internal/job/panel_task.go PanelTask.updatePanel`).
- **Gap:** no automatic retention of old task rows or logs was found in `internal/job`.

### 1.6 Cron jobs

**Internal jobs** use `libtnb/cron` with 5-field specs, wrapped by `Recover` and `SkipIfRunning`, and gated by `normalOnly` so they skip while the panel upgrades. A job can request one immediate run after start (`ace:internal/bootstrap/cron.go NewCron`, `ace:internal/job/job.go Job, NewJobs`). Schedules:

| Job | Spec | Source |
| --- | --- | --- |
| Monitoring sample | `* * * * *` (internal interval in minutes) | `ace:internal/job/monitoring.go` |
| Alert evaluation | `* * * * *` | `ace:internal/job/alert.go` |
| Firewall filter sync / scan detection | `* * * * *` / `*/2 * * * *` | `ace:internal/job/firewall_filter.go`, `firewall_scan.go` |
| Website stats / website expiry | `* * * * *` | `ace:internal/job/website_stat.go`, `website_expire.go` |
| Tamper protection | `* * * * *` | `ace:internal/job/tamper.go` |
| Session cleanup / file share cleanup | `0 * * * *` | `ace:internal/job/user_session_clean.go`, `file_share_clean.go` |
| Panel daily task (VACUUM, panel backup keep 10, IPDB, catalog caches, auto-update) | `0 2 * * *` | `ace:internal/job/panel_task.go PanelTask.Run` |
| Certificate renewal | `0 4 * * *` | `ace:internal/job/cert_renew.go` |
| Self-signed re-key of outdated algorithms | `30 4 * * *` + immediate | `ace:internal/job/cert_rekey.go` |

Cache refreshes from the cloud API are spread with up to 300 s random jitter (`PanelTask.updateCaches`).

**User cron tasks** are written to the system crontab (`ace:internal/data/cron.go cronRepo`):

- Types `shell`, `backup`, `cutoff` (log rotation), `url` (curl), `synctime` (`ace:internal/request/cron.go CronCreate`). Non-shell types generate a script that calls the panel CLI, e.g. `acepanel backup website -n <site> -s <storage>` followed by `acepanel backup clear ... -k <keep>` (`GenerateScript`).
- Each task gets a random script name under `server/cron/` and a log under `server/cron/logs/` (`WriteNewScript`), plus a wrapper script that sets a full `PATH`, appends output to the log, and reports non-zero exits with `acepanel cron failed -i <id> -c <code>` (`generateWrapper`). The CLI sends a `cron_failed` notification with the last 20 log lines (`ace:internal/service/cli_cron.go CliService.CronFailed`).
- Optional overlap protection: `flock -xn -E 200 <lock> <script>`; exit code 200 means "skipped", not "failed" (`AddToSystem`, `cronLockSkipCode`).
- Second-level schedules (`*/N * * * * *`) are emulated with a per-minute wrapper that loops `60/N` times (`parseSeconds`, `generateWrapper`).
- Install: `( crontab -l | grep -v -F <wrapper>; echo "<spec> <wrapper>" ) | crontab -`, then restart `cron`/`crond` (`AddToSystem`, `restartCron`).
- Validation: a regex accepting 5–7 fields, month/day names and `@every`/`@daily` macros (`ace:internal/rule/cron.go`). Backup names after placeholder expansion must be unique and slash-free (`ace:internal/biz/cron.go CronUsecase.checkBackupNames`).
- Logs are appended forever; no rotation of cron logs was found.

**For Armilore:** its in-process scheduler (`arm:src/jobs.rs start, launch`) is cleaner than editing crontab. Keep it and borrow the overlap policy, failure notifications, CLI-callable job runs and time-zone support.

### 1.7 Database and migrations

- Main DB: `panel/storage/panel.db` opened with `_txlock=immediate`, `busy_timeout(10000)`, WAL, `synchronous(NORMAL)`, and a single connection (`SetMaxOpenConns(1)`); GORM's per-statement transactions are disabled; SQL is logged to a rotated `db.log` (`ace:internal/bootstrap/db.go NewDB`).
- High-volume data lives in separate SQLite files opened on demand and kept open: `monitor.db`, `stat.db`, `scan.db`, `tamper.db` (`ace:internal/data/helper.go openSharedDB, openDB`). Each has its own migration list (`ace:internal/migration/monitor.go MonitorMigrations`, `website_stat.go WebsiteStatMigrations`). This keeps the main DB and its backups small and avoids lock contention.
- Large JSON columns use a custom `zstd` GORM serializer that stores compressed bytes only when that is smaller, and reads both forms (`ace:internal/data/zstd.go zstdSerializer`).
- Migrations: `gormigrate` with an append-only list of string ids `YYYYMMDD-name` registered in `init()` (`ace:internal/migration/v1.go`, `migration.go`). Most entries are `AutoMigrate`, but data migrations exist: `20260815-cert-multi-websites` moves the cert↔website relation and drops a column; `20261210-normalize-database-users` dedupes rows inside a transaction before creating a unique index (`normalizeDatabaseUsers`). Adding a model field requires appending a migration (`ace:AGENTS.md`, "容易踩的坑").
- Migrations run first on server start (`ace:internal/app/ace.go Ace.Run`). The CLI ignores migration errors so repair commands still work on a broken DB (`ace:internal/app/cli.go Cli.Run`).
- Daily maintenance: `wal_checkpoint(TRUNCATE)`, `VACUUM`, checkpoint again, and the same for auxiliary DBs; failures are surfaced through a health registry instead of failing silently (`ace:internal/job/panel_task.go PanelTask.vacuum`, `ace:internal/app/health.go`).

### 1.8 Config and startup

- Config file: YAML at `/opt/ace/panel/storage/config.yml`, falling back to `./config.yml` for tests (`ace:pkg/config/config.go Load`). Sections: `app{debug, key, locale, timezone, root, api_endpoint, download_endpoint}`, `http{port, entrance, entrance_error, tls (off|acme|self-signed|custom), login_captcha, ip_header, trusted_proxies, bind_domain[], bind_ip[], bind_ua[]}`, `database{debug}`, `session{lifetime}`.
- `initGlobal` requires a 32-character app key (used for field encryption and entrance HMAC), sets `app.Root` (default `/opt/ace`), locale and the process time zone (`ace:internal/bootstrap/conf.go initGlobal`).
- Panel settings that are not needed at boot live in a `settings` table with typed getters (`ace:internal/biz/setting.go SettingKey*, SettingUsecase.Get/GetBool/GetInt/GetSlice`).
- Startup (`ace:cmd/ace/main.go run`, `ace:internal/app/ace.go Ace.Run`): refuse to run as non-root; GC percent 10; build the Wire graph; migrate; start cron; start the task runner; sync the panel certificate to sub-apps; listen. The server redirects plain HTTP on the HTTPS port (`hlfhr`), requires TLS 1.3, and hot-reloads the certificate through fsnotify (`ace:internal/bootstrap/http.go NewHttp, NewTLSReloader`; `ace:pkg/tlscert/reloader.go Reloader`).
- Shutdown on SIGINT/SIGTERM: HTTP `Shutdown` with 30 s, stop cron, cancel and wait for the runner, close the certificate watcher.
- The SPA is served from embedded, brotli-precompressed assets with immutable caching for hashed files and `no-cache` for `index.html` (`ace:internal/bootstrap/http.go newPrecompressedSPAHandler, setCacheControl`).

### 1.9 CLI

`urfave/cli/v3` command definitions in `ace:internal/command/*.go`, logic in `ace:internal/service/cli*.go CliService`. With no arguments on a TTY it opens an interactive menu (`ace:internal/app/cli.go Cli.Run`, `ace:pkg/tui`). Command groups:

- Service: `status|start|stop|restart`; panel `update`, `sync`, `fix`, `info` (prints login info, optionally resets the password), `port`, `sync-time`, `clear-task`, `init` (`ace:internal/command/service.go`, `panel.go`).
- Access recovery: `entrance on|off|error`, `bind-domain on|off`, `bind-ip on|off`, `bind-ua on|off`, `https on|off|generate` (`ace:internal/command/entrance.go`, `https.go`).
- Users: `user list|create|delete|username|password|2fa|passkey`; when the password is omitted it is read from `ACEPANEL_PASSWORD` or an interactive prompt, which keeps it out of shell history (`ace:internal/command/user.go`).
- Data: `backup list|website|database|path|panel|clear`, `restore website|database|panel`, `cutoff website|container|clear` (`ace:internal/command/backup.go`, `restore.go`, `cutoff.go`).
- Objects: `app install|uninstall|update|list|write|remove`, `website create|rebuild|remove|delete|list|cert|write`, `database add-server|delete-server|list-server`, `cert list|renew`, `cron list|run|status|failed`, `firewall status|on|off|list|port`, `setting get|write|remove`, `webserver reload`.

The CLI is also an internal API: cron scripts call `backup`/`cutoff`/`cron failed`, and app install scripts call `app write <slug> <channel> <version>` to register a successful install (`ace:internal/service/cli_app.go CliService.AppWrite`; `ace:internal/data/app.go appRepo.dockerInstallScript`).

### 1.10 Copy, adapt, or skip (Rust/Axum view)

| Pattern | Verdict | Notes |
| --- | --- | --- |
| Route table with auth level, rate limit, docs per endpoint (`ace:internal/route/route.go`) | Copy | Centralizes policy; Armilore currently relies on per-handler calls. |
| Typed request structs + one validation pass + DB-backed rules | Copy | `validator`/`garde` crates; existence checks can live in the service layer. |
| Single response envelope, status codes by error class | Copy | Armilore has `{"ok","data"}` / `{"ok","error"}`; add error codes. |
| Server-side single-locale messages | Skip | Keep SPA-side i18n; return codes. |
| DB-backed single-worker task queue with per-task log file, dedupe key, cancel + cleanup command, zombie recovery, graceful wait | Copy | Section 3d. |
| Process-group execution and group kill (`ace:pkg/shell/exec.go Command`) | Copy | `CommandExt::process_group(0)` + `killpg`. |
| Shell strings built with `fmt.Sprintf("... '%s' ...")` (`shell.Execf`) | Skip | Armilore already uses argv; AcePanel's own policy ignores injection. |
| Separate SQLite files for time series, zstd JSON columns, nightly checkpoint/VACUUM | Copy | Keeps the main DB and its backups small. |
| Append-only, id-keyed migrations | Copy | `rusqlite_migration` or a `schema_migrations` table. |
| `context.WithoutCancel` once files are written, so a client disconnect cannot leave a half-applied change | Copy | In Rust, spawn the apply on a task that is not cancelled when the request future is dropped. |
| Field encryption with an app key in GORM hooks (`ace:internal/biz/helper.go encryptFields`) | Copy | XChaCha20-Poly1305; key file outside the DB. |
| Health registry for degraded states (`ace:internal/app/health.go`) | Copy | Cheap, useful for the dashboard. |
| Wire DI, global mutable `app.Root/Key/Locale` (`ace:internal/app/global.go`) | Skip | Pass config through `AppState`. |
| HMAC entrance cookie, SPA served at `/` | Optional | Armilore keeps the entrance in every URL with `Referrer-Policy: no-referrer`; simpler and fine. |
| RSA-encrypted login payload with one-time nonce (`ace:internal/service/user.go GetKey, Login`) | Skip | Only useful over plain HTTP; Armilore defaults to TLS. Keep a one-time nonce only if plain HTTP stays supported. |
| Writing to the system crontab for user cron | Skip | Keep Armilore's in-process scheduler. |
| CLI as an internal API for scripts | Adapt | Useful for appstore scripts (`armilore app mark`, `armilore backup`). |

---

## 2. Feature inventory

| Module | User-facing features | Main sources |
| --- | --- | --- |
| Websites | Types static / PHP / reverse proxy. Multiple domains and listen addresses, IDN via punycode, IPv6 literals, optional automatic `[::]` listens. Document dir vs runtime root, index files. HTTPS: certificate+key, TLS versions, HSTS, OCSP stapling, HTTP→HTTPS redirect, HTTP/3 (`quic` + Alt-Svc). PHP version per site, rewrite presets (27 for nginx: wordpress, laravel, thinkphp, discuz, ...), `open_basedir` via `.user.ini` + `chattr +i`. Upstreams (round robin / least_conn / ip_hash / random, keepalive, resolver). Reverse proxies per location (Host, SNI, cache, buffering, headers, response body replace, HTTP version, timeouts, retry, body size, backend TLS verify, response headers, allow/deny). Redirects (host / URL / 404, status, keep URI). Rate limit, real IP, per-path basic auth, site and shared custom snippets. Access stats toggle, custom log paths. Enable/disable with a stop page, expiry date with auto-disable, default site, default pages (index/stop/404), switch type, reset config, rebuild for another web server, remark, project binding, create a DB with the site, delete with optional files/DB. | `ace:internal/route/website.go`, `ace:internal/request/website.go`, `ace:internal/biz/website.go`, `ace:internal/data/website*.go`, `ace:pkg/webserver/**`, `ace:pkg/embed/rewrites/nginx/` |
| Certificates / ACME | Accounts per CA (Let's Encrypt, ZeroSSL with automatic EAB, Google, Google CN mirror, LiteSSL, SSL.com, custom EAB) and key types (P-384, RSA 3072/4096). DNS provider credentials (Aliyun, Tencent, Huawei, West.cn, Cloudflare, Gcore, Porkbun, NameSilo, ClouDNS). Certificates: create, upload (paste or file paths that are re-read on renewal), self-signed, obtain (HTTP-01 or DNS-01 with CNAME alias), renew (manual + daily ARI-driven), deploy to sites (optionally enabling HTTPS), deploy script with `{cert}`/`{key}` placeholders, hooks for apps. Live progress over WebSocket. Panel certificate via ACME (including IP certificates). | `ace:internal/route/cert.go`, `ace:internal/biz/cert*.go`, `ace:internal/data/cert*.go`, `ace:pkg/acme/*.go`, `ace:internal/job/cert_renew.go`, `ace:internal/service/ws.go CertObtain, CertRenew` |
| Apps / plugins | Catalog from a cloud API with categories and channels; install / uninstall / update as queued tasks; dependency and mutual-exclusion expressions; minimum panel version per channel; custom compile arguments and pre-script for selected apps; home-page pinning and order; Docker version selection. 34 built-in app modules with their own pages: config editors and "tune" forms, status, error logs, service controls, plus app-specific features (nginx stream servers/upstreams, MySQL/PostgreSQL users, Redis, Supervisor programs, FRP, Fail2ban jails, Stalwart mail, phpMyAdmin/pgAdmin, Prometheus/Grafana, ...). | `ace:internal/biz/app.go`, `ace:internal/data/app.go`, `ace:internal/apps/**`, `ace:pkg/api/app.go` |
| Runtimes | Install/uninstall/update PHP, Go, Java, Node.js, Python, .NET; set default CLI version; registries/mirrors (Go proxy, npm, pip, Composer). PHP: php.ini and FPM config editors and tune forms, FPM load and process list, logs, slow log, extensions install/remove, OPcache status/reset, session cleanup, Composer install. | `ace:internal/route/environment.go`, `ace:internal/service/environment*.go` |
| Projects | Long-running apps as managed systemd units: exec start/stop/reload/pre/post, user, restart policy, timeouts, env vars, stdout/stderr targets, dependencies, memory/CPU limits, hardening (`NoNewPrivileges`, `ProtectSystem`, `ProtectHome`, `PrivateTmp`, read-write/read-only paths), status and resource usage. | `ace:pkg/types/project.go ProjectDetail`, `ace:internal/biz/project.go`, `ace:internal/data/project.go` |
| Databases | Servers (local or remote) of type MySQL, PostgreSQL, MongoDB, ClickHouse, SQLite, Redis, Elasticsearch; connectivity probe; sync users; databases create/delete/owner/comment; users with privileges; Redis key browser (TTL, rename, flush); Elasticsearch index and document browser. Passwords encrypted at rest. | `ace:internal/route/database*.go`, `ace:internal/biz/database*.go`, `ace:pkg/db/*.go` |
| Containers | Docker/Podman through the Engine API socket: containers (create, update, start/stop/restart/pause/kill/rename/prune, logs, terminal), Compose projects under `<root>/compose/<name>/docker-compose.yml` (up/down/edit), images (pull with live progress, import/export, prune), networks, volumes, compose templates from a catalog. | `ace:internal/route/container.go`, `ace:internal/data/container*.go`, `ace:pkg/docker/*.go`, `ace:internal/route/template.go` |
| Files | List with search (recursive), create, read with encoding detection, save in a chosen encoding, truncate, delete, move/copy with overwrite flag, upload, chunked resumable upload with per-chunk SHA-256, download, remote download (aria2c task), size (du), permissions/owner (recursive), compress/extract as tasks (tar.gz/xz/zst, zip, 7z), reverse-paged tail for files, systemd units and containers, live follow over WebSocket, share links with expiry and download limit, favorites, immutable-flag display, tamper-protection integration. | `ace:internal/route/file.go`, `ace:internal/service/file.go`, `ace:pkg/io/*.go`, `ace:internal/biz/file_share.go`, `ace:internal/biz/file_favorite.go` |
| Terminal / SSH | Local PTY command sessions, saved SSH hosts (password or key, encrypted), SSH terminal with resize, file browser and transfer between hosts with progress, container exec terminal, command output streaming. | `ace:internal/service/ws.go`, `ace:pkg/shell/pty.go`, `ace:pkg/ssh/*.go`, `ace:internal/route/ssh.go` |
| Cron | Shell, backup, log-cutoff, URL, time-sync tasks; second-level schedules; flock overlap guard; enable/disable; run now; failure notifications. | `ace:internal/biz/cron.go`, `ace:internal/data/cron.go` |
| Backups / storage | Backup types: path, website, MySQL, PostgreSQL, ClickHouse, Redis, Valkey, panel. Storage: local, S3 (own SigV4 client with multipart), SFTP, WebDAV; secrets encrypted. Formats tar.xz/gz/zst, zip, 7z. Upload, download, delete, restore; retention by count per name, local and remote; log cutoff with upload. | `ace:internal/biz/backup*.go`, `ace:internal/data/backup*.go`, `ace:pkg/storage/**` |
| Firewall | Status on/off, port rules (ranges, tcp/udp/both, IPv4/IPv6, source/destination address, accept/drop/reject, in/out), IP rules, port forwarding, ping toggle, xlsx import/export, port-usage view, container port filtering, IP list subscriptions (block/allow) with cron refresh, port-scan detection with automatic blocking via a panel-owned nftables table. | `ace:internal/route/firewall.go`, `ace:pkg/firewall/**`, `ace:internal/biz/firewall_*.go`, `ace:internal/job/firewall_*.go` |
| Monitoring / alerts | Per-minute host samples (CPU, load, memory, swap, per-NIC and per-disk counters, top processes) with retention days; charts by time range; 21 alert types (CPU, memory, swap, load, disk usage/inodes, disk IO, NIC rates, website 5xx/error rate, service/project/container/app down, DB unreachable, cert/website expiry) with operator, threshold, consecutive-hit duration, silence, channels; alert history; SSH brute-force and login notifications. | `ace:internal/biz/monitor.go`, `ace:internal/biz/alert*.go`, `ace:internal/job/monitoring.go` |
| Notifications | Channels (SMTP only, config encrypted), per-event enablement for login, failed logins, SSH login/brute force, cert renewal failure, backup failure, task/cron failure, website expiry, tamper, health. | `ace:internal/biz/notify.go`, `ace:pkg/notify/*.go` |
| Logs | Panel app/db/http logs by date, level, keyword with operator names; clean; SSH login log; toolbox scan/clean of large log files. | `ace:internal/route/log.go`, `ace:internal/data/log.go`, `ace:pkg/sshlog/*.go`, `ace:internal/service/toolbox_log.go` |
| Settings / security | Panel name, update channel, offline mode, auto update, default website/backup/project paths, backup format, container socket, custom logo, hidden menus, public IPs, GeoIP DB, port (checks the port is free and opens it in the firewall), entrance and wrong-entrance response, login captcha, TLS mode, IP header and trusted proxies, bind domain/IP/UA, session lifetime, memo. Anti-tamper (chattr or eBPF) with rules and logs. | `ace:internal/biz/setting.go`, `ace:internal/route/setting.go`, `ace:internal/route/tamper.go` |
| Users | Multiple users (all administrators), username/password/email, TOTP 2FA, passkeys (WebAuthn), API tokens with IP allowlist and expiry, hourly cleanup of expired sessions. | `ace:internal/route/user*.go`, `ace:internal/biz/user*.go` |
| Nodes | No multi-node agent. Closest features: saved SSH hosts with remote file transfer, and server migration (import from BaoTa/1Panel, push to another AcePanel). | `ace:internal/biz/ssh.go`, `ace:internal/biz/toolbox_migration*.go` |
| Toolbox | System: swap, time zone, time, NTP sync and servers, hostname, hosts. Disk: list, partitions, mount/umount, format, init, fstab, LVM (PV/VG/LV, extend), SMART, RAID. Network: connection list, interface config with confirm-or-rollback. SSH server: port, password/pubkey auth, root login, root password/key. Benchmark. | `ace:internal/route/toolbox_*.go`, `ace:pkg/disk`, `ace:pkg/network`, `ace:pkg/ssh/server.go` |
| Other | Dashboard (load, system info, counts, top processes, update/restart panel, restart server, health issues), process list/detail/kill/signal, systemd unit management, webhooks (`/webhook/<key>` runs a stored script as a chosen user), website traffic stats (nginx JSON access log over a syslog socket), file share download endpoint. | `ace:internal/route/home.go`, `process.go`, `systemctl.go`, `webhook.go`, `website_stat.go`; `ace:pkg/websitestat` |

---

## 3. Key logic deep dives

### a) Website lifecycle on nginx through `pkg/webserver`

#### Dialect abstraction

- Registry: `webserver.Get(Type)` returns a `Dialect` wrapper around one of `nginx.Dialect{}`, `apache.Dialect{}`, `openlitespeed.Dialect{}`, `caddy.Dialect{}` (`ace:pkg/webserver/webserver.go dialects, Get, Types`). The active type is the `webserver` setting, written by the web server's install script (`ace:internal/data/website_helper.go websiteRepo.dialect`).
- The wrapper adds shared behaviour: `NewVhostOf(type, configDir)`, `Reload` (`BeforeReload` then `systemctl reload <service>`, and on failure it appends the output of the dialect's config test), `ReloadIfRunning` (checks `systemctl` status first and treats a failed status query as an error, not as "stopped"), `Test` (runs `ConfigTest()` and returns output including stderr) (`ace:pkg/webserver/webserver.go Dialect.Reload, ReloadIfRunning, Test, reload`).
- `types.Dialect` interface (`ace:pkg/webserver/types/dialect.go`): `Service()`, `ConfigTest()` (`nginx -t 2>&1`), `HTMLDir()`, `ConfigFile()` (`nginx.conf`), `PanelACMEConf()`, `Features()`, `HTTPSListenArgs()` (`ssl`, `quic`), `ErrorPageConf()`, `PHPCacheConf()`, `SPAConf()`, `LSCacheConf(name)`, `StatConf(name)`, `DefaultSiteConf()`, `WriteDefaultSite(asDefault)`, `HTPasswdLine(user, pass)`, `RewritesDir()`, `BeforeReload()`, `NewVhost(dir)`, `NewPHPVhost(dir)`, and HTTP-01 hooks `WriteSiteChallenge`, `RemoveSiteChallenge`, `WritePanelChallenge`, `RemovePanelChallenge` (each returns "changed?" so the caller only reloads when needed).
- `types.Features{IPv6Listen, Stat, DefaultSite, LSCache, Htaccess}`. Rule from `ace:AGENTS.md`: a config item a web server does not support is hidden in the UI and never written by the backend.
- `types.Vhost` interface (`ace:pkg/webserver/types/vhost.go`): getters and setters for enable, default, listen, server names, index, root, access/error log, SSL config, rate limit, basic auth, real IP, redirects, proxies, upstreams, plus raw fragments (`Config`, `SetConfig` with a generated marker, `SetRawConfig` without it, `RemoveConfig`) and `Save()`. `PHPVhost` adds `PHP()/SetPHP(version)` and `Rewrite()/SetRewrite`.
- Shared value types: `Listen{Address, Args}`, `SSLConfig{Cert, Key, Protocols, HSTS, OCSP, HTTPRedirect, AltSvc}`, `RateLimit{PerServer, PerIP, Rate}`, `BasicAuth{Path, UserFile}`, `RealIP{From, Header, Recursive}` (`ace:pkg/webserver/types/vhost.go`); `Proxy`, `Upstream`, `CacheConfig`, `TimeoutConfig`, `RetryConfig`, `SSLBackendConfig`, `ResponseHeaderConfig`, `AccessControlConfig` (`ace:pkg/webserver/types/proxy.go`); `Redirect{Type host|url|404, From, To, KeepURI, StatusCode}` (`ace:pkg/webserver/types/redirect.go`). Values use nginx syntax as the canonical form (location syntax, `$host` variables), and other dialects translate (`ace:pkg/webserver/types/vars.go VarMap`).

#### On-disk layout per site

Root `/opt/ace/sites/<name>/` (`ace:internal/data/website.go websiteRepo.Create`; sample output in `ace:pkg/webserver/nginx/testdata/proxy.golden`, `php.golden`):

```
sites/<name>/
  config/nginx.conf          # include config/shared/*.conf; server { listen; server_name; root; index; ...; include config/site/*.conf; }
  config/shared/*.conf       # http-level fragments: upstreams 100-199, 010-stat-format, 011-auth maps, user 800-999
  config/site/*.conf         # server-level fragments
  config/fullchain.pem, config/private.key   # site certificate (0600; empty files until HTTPS)
  log/access.log, log/error.log
  htpasswd_<n>               # one per basic-auth rule
  public/                    # default document root
```

Server-level fragment numbering (`ace:pkg/webserver/nginx/data.go`, `ace:internal/data/website_helper.go`): `00-disable.conf` (stop page), `001-acme.conf` (HTTP-01 locations), `010-error-404.conf`, `010-cache.conf` (PHP static caching and deny `.user.ini/.htaccess/.git/.svn/.env`), `010-php.conf`, `010-rewrite.conf` (raw user rewrite), `020-access-log.conf`, `020-error-log.conf`, `021-stats-log.conf`, `100–199-redirect.conf`, `200–299-proxy.conf`, `800–999-<name>.conf` (user snippets, including `800-spa.conf` with `try_files ... /index.html` for static sites, "remove if not needed"). Generated files start with `# Auto-generated by AcePanel. DO NOT EDIT MANUALLY!` (`ace:pkg/webserver/conf/ast.go GeneratedText`; `ace:pkg/webserver/types/fragment.go Fragments`). The global nginx config that loads each site's `config/nginx.conf` is written by the remote nginx install script; it is not in this repository, so the exact include line could not be checked.

#### Generation and parsing

- The main `nginx.conf` is parsed into an AST and modified in place, so unknown directives written by the user survive (`ace:pkg/webserver/nginx/vhost.go baseVhost` comment "就地修改主文件语法树，保留用户手写的指令", `newBaseVhost`, `use`, `reset`). A missing file starts from a template (`ace:pkg/webserver/nginx/data.go defaultConf`).
- The parser is hand-written: quotes and escapes, whole-line and trailing comments, quoted map keys, Lua blocks kept raw, and errors with line numbers (`ace:pkg/webserver/nginx/parser.go Parse, parseDirective, readQuoted, readLuaBlock`). The AST is shared by all dialects (`ace:pkg/webserver/conf/ast.go Directive, Block, Arg, Quote`), with query helpers `Get/GetAll/Set/Add/Remove/RemoveFunc/Find/Walk` (`ace:pkg/webserver/conf/query.go`).
- Rendering sorts directives by a fixed order table (listen, server_name, root, index, limits, auth, SSL, proxy, fastcgi, ..., `include`, logs), keeping comments attached to the following directive and treating `set`/`rewrite`/`return` as one group because rewrite-phase order matters (`ace:pkg/webserver/nginx/data.go order`, `ace:pkg/webserver/conf/sort.go Sort`, `ace:pkg/webserver/nginx/export.go Render, Export, quote, escape`).
- Inside proxy locations, user-native directives are kept after a `# ace:custom` marker and re-attached when the location is regenerated (`ace:pkg/webserver/conf/query.go SplitCustom, AppendCustom`; `ace:pkg/webserver/nginx/proxy.go parseProxy, proxyNode`).
- Settings are read back from disk, not from the DB: `websiteRepo.loadSetting` parses the vhost and fragments into `types.WebsiteSetting` (`ace:internal/data/website.go loadSetting`). The DB stores only identity, type, status, path, SSL flag, cert id, project, remark and expiry (`ace:internal/biz/website.go Website`).
- Fragment writers generate all nodes first and only then delete the old numbered files and write new ones (`ace:pkg/webserver/nginx/proxy.go writeProxyFiles`), with hard limits per range (100 proxies, 100 redirects, 100 upstreams, 200 custom snippets).

#### Create (`ace:internal/data/website.go websiteRepo.Create`; `ace:internal/biz/website.go WebsiteUsecase.Create`)

1. Request validation: name regex `^([A-Za-z0-9]|[A-Za-z0-9][A-Za-z0-9._-]{0,126}[A-Za-z0-9_-])$`, not `phpmyadmin`/`default`, `not_exists:websites,name`, unique non-empty domains and listens (`ace:internal/request/website.go WebsiteCreate`). The service refuses paths that are the panel root or its `server`/`panel` dirs, or their ancestors (`ace:internal/service/file.go protectedPath`, used by `WebsiteService.Create`).
2. Insert the DB row first, then a deferred cleanup removes the row and `sites/<name>` if any later step fails.
3. Build the vhost: listens (+`[::]` copies when the IPv6 setting is on, `ace:pkg/webserver/listen.go WithIPv6Listens`), punycode-encoded and IPv6-wrapped domains, a conflict check across sites that share a port (`ace:internal/data/website_helper.go checkDomains, listenPorts`), root, log paths, type fragments, proxy `location ^~ /` with a computed Host, PHP fragment and index, empty `001-acme.conf`, stats fragment.
4. Write default `index.html` and `404.html` only if absent, empty cert files, then permissions: site dir 0755, docroot 0755 owned by `www`, logs 0701, config 0600; PHP sites get `.user.ini` with `open_basedir=<path>:/tmp/` plus `chattr +i`.
5. Reload is attempted with `ReloadIfRunning`; a reload failure becomes a warning in the response, not an error. Optional DB creation also reports warnings.

#### Update (`ace:internal/data/website.go applyUpdate`; `ace:internal/biz/website.go WebsiteUsecase.Update`)

- The certificate and key are parsed before anything is written, "so the live config never points at broken files".
- Turning HTTPS on merges `443 ssl`+`quic` listens (and `[::]:443`), carrying `default_server` (`ace:pkg/webserver/listen.go MergeHTTPSListens`). Turning it off drops listens with `ssl`/`quic` and unbinds the certificate (`CertID = 0`) so renewal will not overwrite it.
- A pasted certificate that is not yet in certificate management is saved as an `upload` cert and bound to the site (lookup by whitespace-trimmed PEM).
- nginx forbids `ssl` and `quic` on one `listen`, so the writer splits them into two lines (`ace:pkg/webserver/nginx/vhost.go baseVhost.SetListen`).
- Root and path must exist; the `.user.ini` is rewritten when either changes.
- Basic auth: old htpasswd files are removed and one file is written per rule, mode 0644 because the web server user reads it (`ace:internal/data/website_helper.go writeBasicAuthUsers`).
- After saving files and the DB row, the use case calls `ReloadWebServer`. **There is no `nginx -t` before reload and no rollback if reload fails**; the error is returned with the test output attached (`ace:pkg/webserver/webserver.go Dialect.reload`). Armilore is safer here.

#### Enable/disable, default site, rollback

- Disable writes `site/00-disable.conf` containing `rewrite ^(?!/\.well-known/acme-challenge/) /stop.html last;` and a `location = /stop.html` with `auth_basic off` (`ace:pkg/webserver/nginx/vhost.go baseVhost.SetEnable`, `ace:pkg/webserver/types/fragment.go Fragments.SetEnableWith`). The server block stays loaded, so the hostname keeps belonging to this site and ACME challenges still work.
- Default site: a panel-owned `server/nginx/conf/default.conf` with `server_name _`, listens on 80, `443 ssl`, `443 quic reuseport` (IPv4 and IPv6), the default HTML root, and `ssl_reject_handshake on` so unknown TLS hostnames get no certificate (`ace:pkg/webserver/nginx/dialect.go defaultSiteContent, Dialect.WriteDefaultSite, DefaultSiteReuseport`). A site becomes default by adding `default_server` to all its listens (`baseVhost.SetDefault`). `UpdateDefaultSite` backs up every affected file in memory, flips the flags, rewrites `default.conf`, runs `d.Test`, restores all backups on failure, and only then reloads (`ace:internal/data/website.go websiteRepo.UpdateDefaultSite`). It also refuses a target site whose config was not yet rebuilt for the current web server.
- Risky multi-file operations (switch type, reset config, rebuild for another web server) rename the whole config dir to `<config>.<tag>-backup-<unixnano>`, rebuild into an empty dir, and on any error restore the dir, the DB columns and the `.user.ini` (re-applying `chattr +i`); on success the backup dir is deleted (`ace:internal/data/website_rebuild.go backupConfig, restoreConfig, rebuildVhost, SwitchType, ResetConfig, Rebuild`). Switch type even reloads again after restoring when the first reload failed.
- Rebuild for another web server detects the previous dialect by the newest main config file (`sourceDialect`) and reports which settings cannot be migrated (rewrites, custom snippets, rate limit, real IP) (`Rebuild`).
- Deletion runs with a non-cancellable context, removes tamper rules for the path, optional files and DBs, deletes the DB row and disables auto-renew of HTTP-validated certificates that no site references any more, then reloads (`ace:internal/biz/website.go WebsiteUsecase.Delete`, `ace:internal/data/website.go websiteRepo.Delete`).
- Expired sites are disabled every minute and a notification is sent (`ace:internal/job/website_expire.go`).

#### Rewrite, proxy, redirect, SSL, PHP specifics

- **Proxy defaults** (`ace:pkg/webserver/nginx/proxy.go builtinHeaders, proxyNode`): `proxy_http_version 1.1`; `Host` defaults to `$proxy_host`, or `$host` when the upstream is an IP, a bare hostname or a named upstream (`ace:pkg/webserver/types/proxy.go DefaultProxyHost`); always `X-Real-IP`, `X-Forwarded-For`, `X-Forwarded-Proto`, `Upgrade $http_upgrade`, `Connection $connection_upgrade` (WebSocket-ready, relying on a `map` defined in the global config), `Early-Data`; for https upstreams `proxy_ssl_server_name on`, `proxy_ssl_name` (SNI), TLS 1.2/1.3; `proxy_cache off` unless caching is enabled, so a global `proxy_cache` is not inherited; response body replacement clears `Accept-Encoding`; access control writes `deny` items first, then `allow`, then `deny all`; `add_header_inherit merge` when the location adds headers.
- **Location ordering** for display follows nginx precedence: exact, `^~` longest first, regex, plain prefix longest first (`ace:pkg/webserver/types/location.go ProxyOrder`).
- **Upstreams:** `zone <name> 512k`, normalized algorithm, sorted servers, keepalive, resolver (`ace:pkg/webserver/nginx/upstream.go upstreamNode`).
- **Redirects:** host → `if ($host = from) { return code to[$request_uri]; }`, URL → `location = from { return ... }`, 404 → `error_page 404 = @redirect_404` (`ace:pkg/webserver/nginx/redirect.go redirectNodes`); default status 308.
- **SSL:** `ssl_certificate`/`ssl_certificate_key` paths, protocols (default from the setting, otherwise TLSv1.2/1.3), HSTS header, OCSP stapling, Alt-Svc for HTTP/3, and HTTP→HTTPS as `if ($scheme = http) { return 308 https://$host$request_uri; }` plus `error_page 497 =308 https://$host:$server_port$request_uri` for plain HTTP sent to the TLS port (`ace:pkg/webserver/nginx/vhost.go SetSSLConfig, ClearSSL, setHTTPSRedirect`).
- **Basic auth:** per-path rules are compiled into two `map $uri` blocks producing site-unique `$ace_auth_realm_<site>` and `$ace_auth_file_<site>` variables, longest path first, and the server block uses those variables (`ace:pkg/webserver/nginx/auth.go generateAuthMaps`, `ace:pkg/webserver/types/safename.go SafeName`). This avoids duplicating every location. Passwords are stored as `{PLAIN}` lines so the UI can show them (`ace:pkg/webserver/nginx/dialect.go HTPasswdLine`; `ace:internal/data/website_helper.go readBasicAuthUsers`); do not copy that part.
- **PHP:** `010-php.conf` has `location ~ \.php$ { try_files $uri =404; fastcgi_pass unix:/tmp/php-cgi-<ver>.sock; fastcgi_index index.php; fastcgi_param HTTP_HOST $host; include fastcgi.conf; include pathinfo.conf; }`; the version is recovered from the socket name (`ace:pkg/webserver/nginx/vhost.go phpVhost.SetPHP`, `ace:pkg/webserver/types/vhost.go PHPVersionFromSocket`). Rewrite presets are embedded per dialect (`ace:internal/data/website.go GetRewrites`, `ace:pkg/embed/rewrites/nginx/*.conf`).
- **Stats:** a per-site JSON `log_format` and `access_log syslog:server=unix:/tmp/ace_stats.sock,...` feed an in-panel aggregator (`ace:pkg/webserver/nginx/dialect.go StatConf`, `ace:pkg/websitestat`).
- **Default page:** sites get `error_page 404 /404.html` and localized default pages (`ace:internal/data/website.go Create`).

#### What Armilore should take for its `driver` block

The appstore nginx manifest already declares a driver: `syntax`, `config_dir`, `enabled_dir`, `custom_dir`, `log_dir`, `rules_dir`, `file_pattern: armilore-%s.conf`, `template: templates/site.conf.tmpl`, `test_action: test`, `reload_action: reload`, and a `features` list; the `system` alternative points at `/etc/nginx/...` and adds a `waf` feature with `feature_files` (`store:apps/nginx/data.yml`). The scripts implement `test` and `reload`; the system variant also refuses a "false success" when the main config does not include `sites-enabled` (`store:apps/nginx/scripts/system.sh test_system`). Armilore's Rust code ignores all of this: `RawManifest` has no `driver`/`alternatives` fields (`arm:src/store.rs RawManifest`), paths are hard-coded (`arm:src/site_config.rs NginxPaths::from_root`), and the nginx binary is called directly (`arm:src/handlers/websites.rs nginx_runtime, run_nginx`). The template is Go `text/template` syntax, which the Rust side does not render.

A shape that mirrors AcePanel's split between a dialect and a vhost, sized for Armilore's "spec in DB, render on apply" model:

```rust
/// Parsed from data.yml `driver` (or the selected `alternatives[].driver`).
pub struct DriverSpec {
    pub package: String,          // "nginx"
    pub deployment: String,       // "standalone" | "system"
    pub syntax: Syntax,           // Nginx, later Caddy
    pub config_dir: PathBuf,      // sites-available
    pub enabled_dir: Option<PathBuf>,
    pub custom_dir: PathBuf,
    pub log_dir: PathBuf,
    pub file_pattern: String,     // "armilore-%s.conf"
    pub test_action: String,      // run.sh action id
    pub reload_action: String,
    pub features: BTreeSet<Feature>, // static, php, proxy, ssl, http2, http3, hsts, ...
}

pub struct RenderedSite {
    pub files: Vec<ManagedFile>,      // path, bytes, mode; all under driver dirs
    pub enable_link: Option<(PathBuf, PathBuf)>,
}

pub trait WebServerDriver: Send + Sync {
    fn spec(&self) -> &DriverSpec;
    /// Pure function: same spec -> same bytes. Rejects features not in `spec().features`.
    fn render(&self, site: &SiteSpec, ctx: &RenderCtx) -> anyhow::Result<RenderedSite>;
    fn render_default_server(&self, ctx: &RenderCtx) -> anyhow::Result<ManagedFile>;
    async fn running(&self) -> anyhow::Result<bool>;     // run.sh detect
    async fn test(&self) -> Result<(), CommandOutput>;   // run.sh <test_action>
    async fn reload(&self) -> Result<(), CommandOutput>; // run.sh <reload_action>
}
```

Keep the transaction generic and outside the driver (generalizing `arm:src/handlers/websites.rs attempt_apply`): snapshot every file the render touches, write atomically, run `test`, `reload` only when running, restore the snapshot on any failure, and test/reload again after a restore. That is AcePanel's `UpdateDefaultSite` pattern applied to every write. Keep Armilore's model (DB spec is the source of truth, configs are rendered deterministically) rather than AcePanel's parse-back model; the parse-back model only pays off with a robust per-dialect parser and golden tests (`ace:pkg/webserver/nginx/parser_test.go`, `vhost_test.go`, `ace:pkg/webserver/internal/golden`). User edits belong in the driver's `custom_dir` include, which the template already plans for (`store:apps/nginx/templates/site.conf.tmpl`, `include {{ .CustomFile }}`).

### b) Certificates

**Data model** (`ace:internal/biz/cert.go Cert`): account id, DNS provider id, key type (`P384`, `3072`, `4096`, `upload`), domains, DNS alias map, auto-renew flag, ACME `RenewalInfo` (ARI), certificate URL (needed for renewal), PEM cert and key, optional `CertPath`/`KeyPath` for file imports, deploy script; sites reference certs through `websites.cert_id` (many sites per cert since migration `20260815-cert-multi-websites`). Accounts store email, CA, EAB `kid`/`hmac`, account private key and key type (`ace:internal/biz/cert_account.go CertAccount`; `Directory()`, `EAB()`). DNS providers store type plus `{ak, sk, dns_server, skip_verify}` (`ace:internal/biz/cert_dns.go`, `ace:pkg/acme/solvers.go DNSParam`). Certificate keys, account keys and DNS credentials are stored in plaintext (no `encryptFields` hook in these models).

**Accounts:** `CertAccountUsecase.register` resolves EAB (Google CN and ZeroSSL fetch EAB automatically, others need it typed in), registers with the CA, and stores the account key (`ace:internal/biz/cert_account.go register`). A default Let's Encrypt account is created on demand from the user's email (`GetDefault`). Clients are rebuilt from the stored key for every operation (`ace:pkg/acme/acme.go NewPrivateKeyAccount`).

**Issuance** (`ace:internal/biz/cert.go ObtainAutoWithProgressCallback, prepareChallenge, issue, obtain, afterIssue`):

1. Build the client from the account.
2. Choose the challenge. With a DNS provider: DNS-01. Without one: the cert must be bound to at least one site and contain no wildcard; HTTP-01 uses a map from each site's server names to that site's `site/001-acme.conf`, with all bound sites as fallback (`ace:internal/data/cert.go certRepo.HTTPConfs`).
3. Generate a fresh key (P-384 or RSA), CSR, and order; for IP SANs the order uses the Let's Encrypt `shortlived` profile (`ace:pkg/acme/client.go Client.ObtainCertificate`). The ACME exchange has a 10-minute timeout that does not cover deployment.
4. Save chain, key, URL and renewal info, deploy to bound sites, run the deploy script, run registered cert hooks (failures only logged) (`afterIssue`, `ace:internal/biz/cert_hook.go`).

**HTTP-01 solver** (`ace:pkg/acme/solvers.go httpSolver.Present/CleanUp/confsFor`): for each challenge it appends `location = /.well-known/acme-challenge/<token> { default_type text/plain; return 200 "<keyauth>"; }` to the matching site's acme fragment (exact domain, then `*.parent`, then fallback list), and reloads only if something changed; cleanup removes the snippet and reloads with a non-cancellable context (`ace:pkg/webserver/nginx/dialect.go WriteSiteChallenge, RemoveSiteChallenge, challengeConf`). The panel's own certificate uses a dedicated `acme.conf` server block listening on 80/[::]:80, or a built-in HTTP server on :80 when nothing listens there; a global mutex serializes panel challenges (`panelSolver`, `WritePanelChallenge`). Each site issuance therefore reloads nginx at least twice (once per challenge presented, once per cleanup).

**DNS-01 solver** (`ace:pkg/acme/solvers.go dnsSolver`): libdns providers (Aliyun, Tencent, Huawei, West.cn, Cloudflare, Gcore, Porkbun, NameSilo, ClouDNS) (`NewDNSProvider`). Optional CNAME delegation: the alias map rewrites the TXT record name, falling back from `*.example.com` to `example.com` (`resolveAlias`); the zone is the public-suffix eTLD+1. Records are appended, not replaced, because a wildcard and its apex share the record name. Propagation is polled against 8.8.8.8 or a configured resolver every 5 s, up to 120 attempts, or a fixed 60 s wait with `skip_verify` (`Wait`). Cleanup deletes exactly the records it created.

**Renewal** (`ace:internal/job/cert_renew.go CertRenew.Run`, daily at 04:00): skip certs without auto-renew and pasted uploads; for ACME certs refresh ARI when `NeedsRefresh()` and renew when `now >= RenewalInfo.SelectedTime`; path-imported uploads are re-read and redeployed only when the files changed (`CertUsecase.reload`); failures send a `cert_renew` notification unless the job was cancelled. Renewal requires `CertURL`, i.e. a previously successful issuance (`RenewWithProgressCallback`). The panel certificate is also maintained: self-signed is regenerated when it has less than 30 days left; ACME renews at less than 2 days, or 30 days when a bind domain is set.

**Deploying to sites** (`ace:internal/biz/cert.go CertUsecase.deploy`; `ace:internal/data/cert.go certRepo.BindWebsites, WriteCertFiles, EnableWebsiteSSL`): refuse unissued certs; replace the set of bound sites atomically (`BindWebsites` transaction); write `fullchain.pem`/`private.key` (0600) into each site's config dir; optionally enable HTTPS (merge 443 listens, set SSL config with the TLS-version setting); `ReloadIfRunning` with a non-cancellable context.

**Website "obtain certificate"** (`ace:internal/biz/website.go WebsiteUsecase.ObtainCert, discardCert`): wildcards require a DNS provider; reuse the site's cert only when it is issuable and bound to this site alone, otherwise create a new P-384 cert bound to the site with the default account. If issuance fails, the new, still-empty cert is deleted and the site is re-bound to its previous cert with a compare-and-swap update (`ace:internal/data/cert.go certRepo.RebindWebsite`).

**Self-signed and upload:** `GenerateSelfSigned(domains)` (`ace:pkg/cert/cert.go`); outdated self-signed algorithms are re-keyed at startup and daily (`ace:internal/job/cert_rekey.go`). Uploads parse the cert and key, **verify the key matches the certificate** ("an unpaired cert would make the web server fail to reload"), and derive the domains from the certificate's SANs (`ace:internal/biz/cert.go CertUsecase.loadUploaded`; `ace:pkg/cert/cert.go ParseCert, ParseKey, Match, SANs`). The same validation runs before the panel certificate or a site certificate is written (`ace:internal/biz/setting.go UpdatePanel, UpdateCert`; `ace:internal/data/website.go applyUpdate, UpdateCert`). Progress for obtain/renew streams over `/api/ws/cert/obtain|renew` (`ace:internal/service/ws.go handleCertWs`).

**For Armilore:** use `instant-acme` for the protocol. Prefer a shared webroot for HTTP-01 over AcePanel's reload-per-challenge snippets: the appstore template already plans `location ^~ /.well-known/acme-challenge/ { root <ROOT>/server/acme; }` (`store:apps/nginx/templates/site.conf.tmpl`), which needs no reload. Copy the rest: validation before write, ARI renewal, discard-on-failure, deploy plus reload-if-running, failure notification.

### c) App / plugin model

Two layers exist.

**Catalog apps** (install/uninstall/update):

- The catalog comes from a cloud API (`ace:pkg/api/app.go App, API.Apps`), cached in a DB `cache` table and refreshed daily with jitter (`ace:internal/biz/cache.go`, `ace:internal/job/panel_task.go updateCaches`). An app has `channels[]{slug, name, panel (minimum panel version), install, uninstall, update (script URLs), version, log}`, a `depends` expression and categories.
- `AppUsecase.do` (`ace:internal/biz/app.go`): install refuses an installed app; uninstall/update require it and reuse the installed channel; uninstall uses the installed version. `ResolveScript` checks the channel's minimum panel version (skipped in debug) and builds `script=$(curl -sSLm 10 --fail --retry 3 <url>) && bash -s -- <channel> <version> <<<"$script"`, avoiding `curl | bash` so a failed download is not executed (`ace:internal/data/app.go appRepo.ResolveScript`, `ace:pkg/shell/exec.go RemoteScript`). Scripts are fetched over HTTPS without a signature or checksum.
- Dependencies: `PreCheck` evaluates the app's `depends` expression (expr-lang) with `apps` (catalog slugs), `installed`, and `self`, and evaluates it twice: against the installed set and against installed ∪ apps in queued tasks, so two queued conflicting installs are caught (`ace:internal/data/app.go appRepo.PreCheck`, `ace:internal/biz/app.go pending`). Uninstall skips this check.
- Execution: in the CLI the script runs inline; otherwise it becomes a task with key `app:<slug>`, which the queue runs and logs (section d). On success the install script itself registers the app by calling `acepanel app write <slug> <channel> <version>` (`ace:internal/service/cli_app.go AppWrite`; example in `ace:internal/data/app.go dockerInstallScript`). Docker installed outside the panel is auto-registered by reading the engine version (`syncDocker`).
- Custom compile options per app (`pre.sh`, `args`) are written to `panel/storage/customize/<slug>` where install scripts read them (`SaveCustom`, `CustomCompileApp`).

**Built-in app modules** (`ace:internal/apps/<slug>`):

- Implement `Route(chi.Router)` and `Status(ctx) string`. `Status` usually asks systemd and aggregates several units into running/stopped/partial/n/a (`ace:pkg/types/app.go AggregateAppStatus`; `ace:internal/apps/nginx/app.go App.Status`).
- Shared helpers (`ace:internal/apps/common/common.go`): `ServeConfig`, `SaveConfig`, `WriteConfig`, `WriteTune` write a config file and call an "apply" function (reload/restart) with a non-cancellable context, and log `app config saved`. **They do not test before writing and do not roll back** if apply fails. `common.WebServer` adds config/error-log/clear/reload for web servers through the dialect (`ace:internal/apps/common/webserver.go`).
- "Tune" forms edit single fields in a config file through `confval` (nginx, ini, toml, yaml, JVM) instead of rewriting the whole file (`ace:internal/apps/confval/*.go`; `ace:internal/apps/nginx/app.go GetConfigTune, UpdateConfigTune, tuneFields`).
- Access is gated by `mustInstall` (section 1.3).

**Lessons for Armilore:** its manifest-driven model (typed action fields, `run.sh` actions, secrets over stdin) is more generic and safer than downloading remote shell scripts. Worth adding from AcePanel: dependency/conflict checks that account for queued tasks; a `detect`-based status/reconcile loop (the appstore scripts already implement `detect`, e.g. `store:apps/nginx/scripts/standalone.sh`, case `detect`); declarative config-file editors with test-then-apply-then-rollback (doing better than `common.writeConfig`); and an internal CLI hook for scripts if they need to report state.

### d) Task queue and cron

Section 1.5 has the full queue algorithm and 1.6 the schedules. Key properties for a Rust port:

- **Scheduling:** wake on notify or every 2 s; oldest `waiting` first; claim with a conditional UPDATE (`ace:internal/taskqueue/runner.go processNext, execute`).
- **Concurrency limit:** exactly one task (single worker). Internal cron jobs run separately with `SkipIfRunning`, so a slow job never overlaps itself (`ace:internal/bootstrap/cron.go`).
- **Logs:** one file per task; frontend tails it; deleted with the task.
- **Idempotency:** dedupe by `Key` while active (`ace:internal/data/task.go Push`); claim is atomic; cancel of a waiting task is atomic.
- **Cancellation:** context cancel → process-group SIGKILL → optional cleanup shell (30 s) → status `canceled`.
- **Crash safety:** leftover `running` → `failed` at start (`clearZombie`).
- **Retention:** none automatic for tasks; app/http/db logs rotate (10 MB, 30 days); cron logs grow; monitor/alert data use retention settings.

Rust sketch:

```rust
pub struct TaskRunner { db: Db, notify: tokio::sync::Notify, current: Mutex<Option<(i64, CancellationToken)>> }
// Run loop: select! { notify.notified(), interval(2s), shutdown }.
// claim: UPDATE tasks SET status='running', log_path=?, started_at=? WHERE id=? AND status='waiting'
// spawn: Command::new(..).process_group(0).stdout(log).stderr(log); on cancel: killpg(pgid, SIGTERM), then SIGKILL after 3s
// finish: UPDATE ... status IN ('success','failed','canceled'), exit_code, finished_at
// startup: UPDATE tasks SET status='interrupted' WHERE status IN ('running')   // Armilore already does this
```

Armilore's existing pieces fit: `tasks` table, `interrupted` marking at startup (`arm:src/jobs.rs start`), per-package guard (`arm:src/handlers/apps.rs run_task`). Missing: the single worker (or a "host mutation" semaphore), log files, cancel, process groups.

### e) Backups

- **What:** path, website (the document root), MySQL, PostgreSQL, ClickHouse, Redis, Valkey, panel (`ace:internal/biz/backup.go BackupType*`). Panel backups contain the binary, `config.yml`, panel TLS files, `customize/`, a `VACUUM INTO` snapshot of the main DB, and the CLI binary (`ace:internal/data/backup_panel.go CreatePanel`).
- **Naming and formats:** `<name>_<YYYYmmddHHMMSS><ext>` (`ace:internal/biz/backup.go backupNamePattern, ParseBackupName`); format from a setting: tar.xz (default), tar.gz, tar.zst, zip, 7z (`ace:internal/data/backup.go backupExt`, `ace:pkg/io/compress.go`). Temporary files go to `$TMPDIR` or `<root>/tmp`, not `/tmp` (`tmpDir`).
- **Storage backends:** `Storage{Delete, List, Put}` plus optional `Renamer` (`ace:pkg/storage/types.go`): local (`ace:pkg/storage/local.go`, checks free space and inodes before writing when the size is known, `preCheck`), S3 with an in-repo SigV4 client and multipart upload (`ace:pkg/storage/s3.go`, `ace:pkg/storage/s3sdk/*.go`), SFTP (`sftp.go`), WebDAV (`webdav.go`). Credentials are encrypted at rest per backend type (`ace:internal/biz/backup_storage.go BackupStorage.secrets, BeforeSave, AfterFind`); a connection test lists the base path before saving (`ace:internal/data/backup_storage.go Check`).
- **Upload safety:** write to `<path>.partial` and rename where the backend supports it, deleting the partial file with a non-cancellable context on failure, so a truncated file is never mistaken for a backup (`ace:internal/data/backup.go upload`). Panel backups use the same temp-then-rename approach so `fix` never picks a truncated archive (`CreatePanel`).
- **Retention:** keep the newest N files per backup name; names must match exactly, not by prefix; only known archive extensions count; deletion is not cancellable; same code for local and remote storages (`ace:internal/data/backup.go clearExpired, ClearExpired, ClearStorageExpired`). Scheduled backups are cron tasks that call the CLI (section 1.6). Panel backups run nightly and keep 10 (`ace:internal/job/panel_task.go backup`).
- **Restore** (`ace:internal/data/backup.go Restore`): website restore extracts into a staging dir created next to the site directory (same filesystem, so the final rename is atomic), unwraps nested archives and recognizes 1Panel exports, refuses an empty archive, then removes the old directory, renames the staged one into place and fixes permissions without cancellation (`restoreWebsite`, `ace:internal/data/backup_archive.go selectWebsiteBackup`). Database restore detects archive types by magic bytes up to 4 levels deep, picks the dump file (or concatenates several `.sql` files in order), and imports through stdin with progress (`prepareDatabaseBackup`, `selectDatabaseBackup`, `ace:internal/data/backup_database.go importFile`). Redis restore replaces the RDB file while handling `appendonly` (`restoreRedisLike`, `disableAppendonly`). Panel restore extracts to a temp dir under the root, overwrites files and restarts (`restorePanel`).
- **Repair:** `acepanel fix` runs `PRAGMA quick_check` on the main and auxiliary DBs, deletes broken auxiliary DBs (rebuilt automatically), and restores the newest panel backup if the main DB or core files are broken (`ace:internal/data/backup_panel.go FixPanel, quickCheck`).
- **Failure notification:** `backup` event, sent synchronously because scheduled backups run in the CLI process (`ace:internal/biz/backup.go notifyFailure`).

### f) Files

All in `ace:internal/service/file.go` unless noted.

- **Validation:** paths must match `^/$|^(/[^/\x00]+)+/?$` (`ace:internal/rule/unix_path.go`); `..` segments are not rejected. Delete and website paths refuse the panel root, `server`, `panel` and their ancestors (`protectedPath`); descendants such as the panel DB file are not protected. Move/copy refuses moving a directory into itself (`transfer`).
- **Upload:** multipart into a temp file `.<name>.*.part` in the target directory, then `rename`, so a failed upload leaves no half file; refuses existing targets unless `force` (`Upload`, `replaceFile`). Chunked resumable upload: the client declares chunk count and size; a bitmap file stores the chunk size in an 8-byte header plus one byte per chunk; each chunk is written at its offset through `io.LimitReader`, must be exactly the chunk size except the last, and can be checked against a SHA-256; finish requires all chunks and renames into place (`ChunkUploadStart`, `ChunkUploadChunk`, `ChunkUploadFinish`, `ChunkUploadCancel`, `chunkTempPaths`). Uploaded files get 0755 and `www:www`.
- **Download:** regular files only (`Download`). Remote download: an aria2c task with a cancel cleanup that removes partial files; the URL is logged without query and userinfo (`RemoteDownload`). It passes `--check-certificate=false`, which should not be copied.
- **Compress / extract:** shell commands built by `CompressShell`/`UnCompressShell` (format by extension, verbose output) and run as queued tasks; compress has a cleanup command that deletes a partial archive; extract can optionally fix permissions (`Compress`, `UnCompress`; `ace:pkg/io/compress.go`).
- **Permissions:** octal mode plus owner/group, optionally recursive; owner/group may be names or ids (`Permission`; `ace:pkg/io/path.go ChmodR, ChownR, Chown`).
- **Search:** filename substring, optionally recursive (`ace:pkg/io/search.go Search`).
- **Editor:** reads with charset detection and saves in a chosen encoding, reporting the exact line of a character the encoding cannot represent (`Content`, `Save`; `ace:pkg/charset`). Saving truncates and rewrites the file in place with its existing mode (`ace:pkg/io/file.go Write`); no revision check, no backup copy.
- **Immutable files:** writes, removes and renames temporarily lift `chattr +i/+a` and restore it afterwards (`ace:pkg/io/file.go Write`, `ace:pkg/io/path.go Remove, rename, unlockTree, relockAttr`); tamper-protected paths are unlocked and re-locked around edits and moves (`moveItem`).
- **Symlinks:** listed with their targets (`formatEntry`, `readlink`); no refusal to follow them.
- **Logs:** reverse pagination from the end of a file, a systemd journal (with a cursor) or a container log (`Tail`, `tailService`, `tailContainer`); live follow over WebSocket with `tail -F`, `journalctl -f` or container logs (`ace:internal/service/ws.go Follow`).
- **Sharing:** public `/download/<token>` links with expiry hours and a download limit, cleaned hourly (`ace:internal/biz/file_share.go`, `ace:internal/job/file_share_clean.go`).
- **Delete** is permanent (`Delete` → `io.Remove`).

### g) Terminal

- **PTY:** `creack/pty` starts `bash -c <command>` with `TERM=xterm-256color` and `LC_ALL=C.UTF-8` (`ace:pkg/shell/pty.go NewPTYTurn`). Output is read in 8 KiB chunks and sent as binary WebSocket frames (`Turn.Pipe`); EIO/EOF after the slave closes is treated as normal end (`isPTYError`). Close sends SIGTERM to the process group and schedules SIGKILL after 3 s (`Turn.Close`, `Turn.Wait`).
- **Input and resize:** `RelayInput` treats JSON messages `{"ping":true}` (answered with `{"pong":true}`) and `{"resize":true,"columns":C,"rows":R}` (bounds-checked to `u16`) as control messages, and writes everything else to the PTY (`ace:pkg/shell/relay.go RelayInput`, `Turn.Resize`).
- **Endpoints:** `/api/ws/pty` takes the first message as the command (`ace:internal/service/ws.go WsService.PTY`); `/api/ws/exec` streams a command's output line by line (`Exec`); `/api/ws/ssh?id=` opens a saved SSH host, requests an `xterm` PTY (initial `h=150, w=80`) and forwards client resizes as `WindowChange` (`Session`; `ace:pkg/ssh/turn.go NewTurn, Handle`); `/api/ws/container/{id}` opens a container exec terminal (`ContainerTerminal`); `/api/ws/ssh/transfer` copies files between hosts with throttled progress (`SSHTransfer`).
- **Keepalive and origin:** WebSocket pings every 30 s with a 10 s timeout cancel the session on a dead peer (`keepalive`). The WebSocket library's default origin check applies; debug mode disables it (`upgradeWS`). API tokens cannot open WebSockets (`ace:internal/middleware/must_login.go`). The session is not re-validated during a long-lived connection.
- **SSH:** host keys are not verified (`ssh.InsecureIgnoreHostKey`, `ace:pkg/ssh/ssh.go NewSSHClient`), and IPv6 hosts are not supported (TODO in the code). Credentials are encrypted at rest (`ace:internal/biz/ssh.go SSH.BeforeSave`).

### h) Firewall

- **Backends:** firewalld (preferred when `firewall-cmd` is on PATH) and ufw; detection only checks PATH, so it never blocks on a hung `firewall-cmd` (`ace:pkg/firewall/firewall.go lockedFirewall.detectFirewall`).
- **Rule model:** `FireInfo{Type normal|rich, Family ipv4|ipv6, Address, PortStart, PortEnd, Protocol tcp|udp|tcp/udp, Strategy accept|drop|reject, Direction in|out}`; `Forward{Protocol, Port, TargetIP, TargetPort}` (`ace:pkg/firewall/consts.go`). Requests validate ranges, protocol and strategy sets, `ipcidr` addresses, and `PortEnd >= PortStart` (`ace:internal/request/firewall.go`).
- **Safety:** every mutation takes a global mutex ("ufw concurrent writes overwrite each other") and runs with a non-cancellable context (`lockedFirewall.Port/RichRules/Forward/Enable/Disable`). Changing a rule's strategy adds the new rule first, then removes the old one, and on failure removes the new rule and re-adds the old one (`ace:internal/service/firewall.go FirewallService.replaceRule`). Changing the panel port opens it in the firewall before saving the config (`ace:internal/biz/setting.go UpdatePanel`, `ace:pkg/firewall/firewall.go OpenPort`).
- **ufw specifics:** simple syntax for plain inbound port rules, extended syntax otherwise; drop/reject rules are prepended because ufw is first-match; "Skipping inserting existing rule" triggers delete-and-re-add with the requested strategy; forwards are kept in a marked block of `/etc/ufw/before.rules` with dedicated nat chains (`ace:pkg/firewall/ufw.go add, addCmd, buildRichCmd, splitForward, forwardBlock`).
- **firewalld specifics:** outbound rules go into a dedicated policy, since zones only filter inbound (`ace:pkg/firewall/firewalld.go ensureOutPolicy, scope`).
- **Listing:** sorted, and rules that differ only by protocol are merged into `tcp/udp` (`mergeRules`); a port-usage view marks which rule ports are listening (`FirewallService.GetPortUsage`).
- **Extras:** a panel-owned nftables table `acepanel` that can only tighten (blocklists, outbound blocks, DNAT'd container ports), with reserved/private ranges exempt (`ace:pkg/firewall/ipset/table.go`); IP list subscriptions refreshed on a cron schedule, keeping the old cache on fetch failure (`ace:internal/biz/firewall_subscription.go`); port-scan detection with auto-block thresholds (`ace:internal/job/firewall_scan.go`); toggling container port filtering rolls the setting back if applying it fails (`ace:internal/biz/firewall_filter.go UpdateContainerPorts`).
- **No dead-man switch for firewall changes.** The confirm-or-rollback pattern exists for network interfaces (`ace:pkg/network/network.go Service.Update, Confirm, Rollback, expire, take`): validate, apply and receive a rollback closure, verify, then start a 30 s timer that runs the rollback unless the client confirms; only one pending change at a time; expiry is logged (`ace:internal/service/toolbox_network.go`). This is the pattern Armilore's roadmap item "可管理的防火墙规则（确认失败回滚）" needs.

### i) Monitoring

- **Sampling:** a per-minute cron job honours an interval setting in minutes (1–120), collects CPU (per-core average), load, memory, swap, NIC and disk IO counters and top processes, and drops the bulky per-CPU and per-filesystem parts before storing (`ace:internal/job/monitoring.go Monitoring.Run`, `ace:pkg/tools/tools.go CurrentInfo`).
- **Storage:** `monitor.db`, one row per sample with `Info` as zstd-compressed JSON, indexed by `created_at` (`ace:internal/biz/monitor.go Monitor`, `ace:internal/data/monitor.go`, `ace:internal/data/zstd.go`).
- **Retention:** delete rows older than `monitor_days`, at most every 6 h; nightly VACUUM of `monitor.db` (`Monitoring.Run`, `ace:internal/job/panel_task.go vacuum`).
- **Charts API:** `GET /api/monitor/list?start=<ms>&end=<ms>` (`ace:internal/service/monitor.go List`, `ace:internal/request/monitor.go MonitorList`) returns aligned series for times, load 1/5/15, CPU, memory available/used, swap, per-NIC sent/received and rates, per-disk read/write totals and rates, top processes (`ace:pkg/types/monitor.go MonitorDetail`). `buildDetail` uses the first sample only as a baseline, computes rates from counter deltas divided by real elapsed time, sets a rate to 0 when a device was absent in the previous sample or when a counter went backwards (reset or wrap), and skips virtual NICs (`ace:internal/biz/monitor.go buildDetail, monitorSeries.record, delta`; `ace:pkg/tools/tools.go IgnoredNIC`).
- **Alerts:** `AlertRule{Type, Target, Operator gt|gte|lt|lte, Threshold, Duration (consecutive hits), Silence (minutes), Channels, Enabled}`; 21 types (`ace:internal/biz/alert.go AlertType*`). The evaluator keeps hit counters, silence deadlines and IO snapshots in memory, records `Alert` rows, notifies channels, and also reports health issues and SSH brute force (`ace:internal/biz/alert_evaluate.go Evaluate, collect, evaluateMetric`; `ace:internal/biz/alert_ssh.go`). Alert history has its own retention (`alert_log_days`).
- **Live view:** current load comes from `POST /api/home/current` (`ace:internal/route/home.go`), separate from the stored history.

### j) Auth and security

- **Login protection** (`ace:internal/service/user.go Login, loginFailed`; `ace:internal/service/login_guard.go loginGuard`):
  - Route throttle of 5 logins per minute per IP bucket.
  - Optional image captcha after 3 failures in the window.
  - A failure counter with a 10-minute window, capped at 10,000 entries; a "suspicious login attempts" notification at 5 failures, at most once per 30 minutes per source; IPv6 counted per /64.
  - The client fetches an RSA public key and a one-time nonce (5-minute TTL, 10,000 cap, `ace:internal/service/pending_store.go`); username and password are RSA-encrypted, and the password ciphertext embeds the nonce to prevent replay (`GetKey`).
  - Wrong 2FA codes count as failures. Successful logins send a `login` notification and reset the counter. Generic "username or password error" for unknown users (`ace:internal/data/user.go CheckPassword`).
- **Weak points:** the public `GET /api/user/is_2fa?username=` returns an error for unknown usernames and the 2FA flag for known ones, which allows user enumeration (`ace:internal/data/user.go IsTwoFA`, `ace:internal/route/user.go`). The password rule caps length at 20 characters (`ace:internal/rule/password.go`). TOTP codes are not protected against reuse within their window (`totp.Validate` in `Login`).
- **2FA:** TOTP SHA-1 with a 32-byte secret; enabling requires a valid code first (`ace:internal/data/user.go GenerateTwoFA, UpdateTwoFA`); the secret is encrypted at rest (`ace:internal/biz/user.go User.BeforeSave/AfterFind`); the CLI can toggle 2FA for lockout recovery (`ace:internal/command/user.go`, `2fa`).
- **Passkeys:** WebAuthn register/login flows with their own throttle (`ace:internal/route/user.go`, `ace:internal/service/user_passkey.go`).
- **Sessions:** section 1.3 (hashed tokens, idle timeout, sliding cookie, optional IP binding, cleanup, revoke on password change).
- **Entrance and binding:** section 1.3 (HMAC entrance cookie, configurable wrong-entrance response, bind domain/IP/UA; CLI can turn each off).
- **API tokens** (`ace:internal/biz/user_token.go UserToken`; `ace:internal/data/user_token.go ValidateReq`): owned by a user; 32 random characters stored encrypted (not hashed) because the server needs the secret to verify HMACs; optional IP/CIDR allowlist; expiry. Request format: `Authorization: HMAC-SHA256 Credential=<token_id>, Signature=<hex>` and `X-Timestamp`. The canonical request is `METHOD\nPATH\nQUERY\nsha256(body)`; the string to sign is `HMAC-SHA256\n<timestamp>\nsha256(canonical)`; the timestamp must be within ±300 s; comparison is constant-time; unknown ids return the same "invalid signature" message to avoid id probing. Tokens are deleted with their user (`ace:internal/data/user.go userRepo.Delete`).
- **Roles:** none. Every user is an administrator (`ace:internal/service/user.go Info`). Deleting the last user is refused (`ace:internal/biz/user.go UserUsecase.Delete`).
- **Secrets at rest:** XChaCha20-Poly1305 with the 32-character app key from `config.yml`, applied in GORM `BeforeSave`/`AfterFind` hooks; decryption failures leave the value unchanged, which tolerates legacy plaintext (`ace:internal/biz/helper.go encryptFields, decryptFields`). Covered: 2FA secrets, API tokens, DB server and DB user passwords, backup storage credentials, SSH credentials, notification channel configs. Not covered: certificate keys, ACME account keys, DNS API credentials.
- **Panel TLS:** modes off / ACME / self-signed / custom; TLS 1.3 minimum; hot reload on file change (section 1.8).

---

## 4. Gap analysis vs Armilore

Modules follow `arm:README_zh.md`, "当前已实现".

### 4.1 Service shell (router, entrance, Origin check, security headers, panel TLS, bind domain)

**Armilore today:** `/{entrance}/api/v1` with 54 routes (`arm:src/router.rs build_router`); `entrance_guard` strips `X-Forwarded-For`, sets `X-Real-IP` from the peer, rejects mismatched `Origin` (scheme from `tls_active`), enforces bind domain, returns 404 for a wrong entrance, adds `nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY` (`arm:src/router.rs entrance_guard`). TLS is read at startup only (`arm:src/main.rs run_server`).

**AcePanel does better:**

- Trusted-proxy aware client IP and IPv6 /64 buckets (`ace:pkg/clientip/clientip.go`). Armilore takes the TCP peer only (`arm:src/router.rs entrance_guard`; `arm:src/handlers/mod.rs client_ip`), so behind a reverse proxy every user is `127.0.0.1`, and the Origin check assumes the panel's own scheme, so a TLS-terminating proxy breaks all browser writes.
- Per-route rate limits declared in the route table (`ace:internal/route/route.go ThrottleRule`).
- Bind IP and bind UA lists, configurable wrong-entrance response (`ace:internal/middleware/entrance.go`).
- Certificate hot reload; TLS 1.3 minimum (`ace:pkg/tlscert/reloader.go`, `ace:internal/bootstrap/http.go NewHttp`).
- Graceful shutdown that waits for the task runner (`ace:internal/app/ace.go Ace.Run`). Armilore's `axum::serve` has no graceful shutdown or signal handling (`arm:src/main.rs run_server`), so running tasks die mid-way and are marked `interrupted` on the next start.
- A 503 "upgrading" gate and a health registry (`ace:internal/middleware/status.go`, `ace:internal/app/health.go`).

**Adopt:** a trusted-proxies setting with right-to-left XFF walking; Origin comparison against the forwarded scheme when the peer is trusted; per-route rate limits; graceful shutdown with a task drain; certificate reload via `RustlsConfig::reload_from_pem_file` on change.

**Armilore already does well:** all assets and API live under the entrance path, `no-referrer` keeps it out of Referer headers; a strict Origin check on every request, not only writes; security headers; dev mode refuses non-loopback listen addresses (`arm:src/main.rs run_server`).

### 4.2 Auth and role-aware UI

**Armilore today:** Argon2id (`arm:src/auth.rs hash_password`); opaque session tokens stored as SHA-256, 7-day absolute TTL, `HttpOnly; SameSite=Strict; Secure` when TLS (`arm:src/auth.rs create_session, lookup_session`; `arm:src/handlers/auth.rs login`); 10 login attempts per IP per minute counted in `login_failures` (`login`); TOTP enrollment bound to the current session with a 5-minute pending row and password re-auth, enable revokes other sessions, disable needs code + password (`mfa_action`); roles admin/operator/viewer; Bearer tokens with scope read/admin (`arm:src/auth.rs authenticate_request`).

**AcePanel does better:**

- Idle timeout with sliding renewal and periodic cleanup (`ace:internal/data/user_session.go Authenticate`). Armilore sessions last 7 days regardless of activity; the stored `client_ip` is never checked (`arm:src/auth.rs lookup_session`).
- Tokens are owned by a user, expire, accept an IP allowlist, never cross the wire (HMAC), and die with their owner (`ace:internal/data/user_token.go ValidateReq`; `ace:internal/data/user.go Delete`). Armilore tokens have no owner, no expiry and no IP restriction; `api_tokens` has no user column (`arm:src/db.rs` schema), deleting a member does not touch tokens (`arm:src/handlers/ops.rs delete_member`), and the role comes from the token scope, not from the creator's current role (`arm:src/auth.rs authenticate_request`). Each token request also runs an `UPDATE api_tokens SET last_used_at` under the global DB mutex.
- Failed logins are logged and can notify; brute-force alerts (`ace:internal/service/user.go loginFailed`). Armilore logs only successful logins (`arm:src/handlers/auth.rs login`).
- Lockout recovery through the CLI: `user 2fa`, `https off`, `bind-domain off`, `entrance off`, `port` (`ace:internal/command/*.go`). Armilore's CLI has `reset-password` and `reset-entrance` only (`arm:src/main.rs Commands`); `reset-password` leaves MFA enabled, so a lost authenticator locks the account out; enabling bind domain is not checked against the Host of the current request (`arm:src/handlers/auth.rs update_panel_access`), and there is no command to disable it or TLS.
- Secrets encrypted at rest (`ace:internal/biz/helper.go encryptFields`). Armilore stores `users.mfa_secret` in plaintext (`arm:src/handlers/auth.rs mfa_action`).

**Adopt:** idle timeout + sliding expiry (e.g. 2 h idle, 7 days absolute); token `owner_id` with `ON DELETE CASCADE`, role capped by the owner's current role, `expires_at`, optional CIDR allowlist, throttled `last_used_at` writes; failed-login audit rows; CLI `mfa disable`, `tls off`, `bind-domain off`, `listen`; refuse enabling bind domain unless the request Host matches; per-IPv6-/64 buckets; TOTP replay protection by storing the last accepted time step.

**Armilore already does well:** real roles (AcePanel has none); MFA status is revealed only after a correct password (AcePanel has an enumeration endpoint); MFA enrollment tied to the session; all sessions (and MCP keys) revoked on password change in one transaction (`arm:src/handlers/auth.rs change_password`); `SameSite=Strict`; password minimum 12 with a 256-byte maximum on change; Argon2 verification at login runs in `spawn_blocking`; the account-state check in `create_session` prevents a race with concurrent password/MFA changes.

### 4.3 Monitoring

**Armilore today:** a 5-second in-memory ring of 17,280 samples (CPU, memory, load1, network totals; disk IO always 0), lost on restart; snapshot with top processes; CPU/memory/disk thresholds raising and resolving `alert_events` (`arm:src/telemetry.rs TelemetryService::new, evaluate_alerts`).

**AcePanel does better:**

- Persistence in a separate SQLite file with retention and nightly VACUUM; per-device counters with reset and gap handling; virtual NICs ignored (`ace:internal/biz/monitor.go buildDetail`; `ace:internal/job/monitoring.go`; `ace:pkg/tools/tools.go IgnoredNIC`). Armilore sums all interfaces including `lo` and container veths (`arm:src/telemetry.rs total_net_rx`).
- Alert rules with targets, operators, consecutive-hit duration and silence; many metric types; notification channels (`ace:internal/biz/alert.go AlertRule`). Armilore alerts on the first disk sysinfo lists (`snap.disks.first()` in `arm:src/telemetry.rs TelemetryService::new`), which may be `/boot` or a snap loop device, and raises an event on a single 5-second spike.
- Top processes only at sample time, per minute. Armilore refreshes every process every 5 s (`sys.refresh_processes(All, true)`), which is costly on busy hosts.

**Adopt:** keep 5-second samples in memory for the live view, and persist 1-minute aggregates (min/avg/max) to `monitor.db` with retention; per-mount disk usage and per-device IO from `/proc/diskstats`; NIC filtering; alert duration and silence; per-mount disk targets.

**Armilore already does well:** no per-minute subprocess calls; down-sampling to at most 240 points per range (`samples_for_range`); an alert event lifecycle with a `resolved_at` time.

### 4.4 App store install loop (MVP)

**Armilore today:** reads `data.yml` per package; validates action params (unknown keys, required, anchored regex, options, `catalog/versions`), secrets over stdin, non-secrets as `ARG_*` (`arm:src/app_actions.rs prepare_action`); confines `run.sh` to the catalog via canonicalization (`arm:src/handlers/apps.rs app_paths`); per-package "already running" guard inside one DB lock; spawns `bash run.sh <action>` with a 30-minute timeout and a 512 KiB output cap; on success sets `app_states` for install/upgrade/uninstall (`run_task`, `execute_action`).

**AcePanel does better:**

- A single serial worker, so two installs never run at once. In Armilore, different packages run concurrently (only the same package is blocked), so two `apt-get` based installs can collide on the dpkg lock.
- Process-group kill and `WaitDelay` (`ace:pkg/shell/exec.go Command`). Armilore's `kill_on_drop(true)` kills `bash` only; on timeout, child processes such as `apt-get`, `curl` or `tar` keep running and may keep holding locks.
- Streaming log file the UI can follow while the task runs (`ace:internal/taskqueue/runner.go`, `ace:internal/service/ws.go Follow`). Armilore collects output with `wait_with_output` and stores it only when the process exits, so a 30-minute install shows nothing until it ends; the `[progress] NN` lines that appstore scripts print (`store:apps/nginx/scripts/standalone.sh install_or_upgrade`) are never surfaced.
- Cancel with a cleanup command (`ace:internal/data/task.go Cancel`, `runner.go runCancelShell`). Armilore has no cancel endpoint.
- Dependency and conflict checks against installed and queued apps (`ace:internal/data/app.go PreCheck`). Armilore has none.
- Status from systemd per app (`ace:pkg/types/app.go AggregateAppStatus`). Armilore trusts the last successful action and never runs the scripts' `detect` action.

**Adopt:** a task runner (section 3d) where install/upgrade/uninstall and other mutating actions share one serial lane while read-only actions (`logs`, `sites`, `modules`, `test`) can run in parallel; `process_group(0)` with SIGTERM then SIGKILL to the group; log file per task plus a follow WebSocket and parsed `[progress]` markers; cancel; a reconcile pass that runs `detect` at startup and after each task; `depends`/`conflicts` fields in `data.yml` evaluated against installed ∪ queued.

**Armilore already does well:** no remote script download at action time (the catalog is local), release artifacts verified by SHA-256 in the scripts (`store:apps/shared/scripts/common.sh armilore_fetch_verified`), staged deployment with automatic rollback (`store:apps/shared/scripts/deploy.sh deployment_begin, deployment_swap, deployment_commit`); typed, validated parameters; secrets never in argv or env; the app state is persisted before the task is marked finished, so pollers never see "success" with stale state (`run_task`).

### 4.5 Websites (standalone nginx, MVP)

**Armilore today:** one `primary_domain` per site, static or proxy, rendered by code (`arm:src/site_config.rs render_nginx_site`), validated against injection (`normalize_domain`, `normalize_upstream`, `resolve_docroot`), docroot confined to `<root>/sites/` (`arm:src/handlers/websites.rs save_website, prepare_site`); atomic write with fsync to `sites-available/armilore-<id>.conf`, symlink into `sites-enabled`, `nginx -t`, `nginx -s reload`, rollback of the previous file and link on any failure (`attempt_apply, write_atomic, set_site_enabled, rollback_site`); a process-wide `WEBSITE_APPLY_LOCK`; status and last error persisted (`mark_application`).

**AcePanel does better:**

- A catch-all default server with `ssl_reject_handshake`, and disable via a stop page (`ace:pkg/webserver/nginx/dialect.go defaultSiteContent`; `ace:pkg/webserver/nginx/vhost.go SetEnable`). Armilore disables a site by removing its `sites-enabled` link (`arm:src/handlers/websites.rs set_site_enabled`), and the managed `nginx.conf` defines no `default_server` (`store:apps/nginx/scripts/standalone.sh write_default_nginx_conf`). Requests for a disabled or unknown hostname are therefore answered by the first server block nginx loaded on port 80, i.e. some other site (`armilore-1.conf`, and note `armilore-10.conf` sorts before `armilore-2.conf`).
- Reload only if running (`ace:pkg/webserver/webserver.go ReloadIfRunning`). Armilore's apply fails, and rolls back, whenever the nginx master is not running, because `nginx -s reload` needs the PID file (`arm:src/handlers/websites.rs run_nginx, attempt_apply`); while nginx is stopped every site save ends in `apply_status = error`.
- Multiple domains, punycode, IPv6 literals, and a cross-site conflict check that considers ports (`ace:internal/data/website_helper.go checkDomains`). Armilore accepts one ASCII domain per site (no IDN, no IPv6, no wildcard) and checks uniqueness of that single domain in the DB (`arm:src/site_config.rs normalize_domain`; `arm:src/handlers/websites.rs save_website`).
- Proxy defaults that work for WebSocket apps and for vhost-based upstreams: `Upgrade`/`Connection $connection_upgrade` and `Host $proxy_host` for external domains (`ace:pkg/webserver/nginx/proxy.go builtinHeaders`; `ace:pkg/webserver/types/proxy.go DefaultProxyHost`). Armilore always sends `Host $host` and no upgrade headers (`arm:src/site_config.rs render_nginx_site`); `$connection_upgrade` also needs a `map` in the managed `nginx.conf`.
- Driver-agnostic code through `webserver.Get(type)` (`ace:pkg/webserver/webserver.go`). Armilore hard-codes standalone paths and ignores `data.yml driver` (section 3a).
- Default `index.html`/`404.html` for new sites without overwriting existing files (`ace:internal/data/website.go Create`). Armilore creates an empty docroot, so a new static site returns 404/403.
- A site-level ACME challenge path that survives disable (`ace:pkg/webserver/nginx/vhost.go SetEnable`).

**Edge cases in Armilore to fix** (`arm:src/handlers/websites.rs cleanup_site_files`): delete removes the config and link first and then runs `nginx -t`; if the test fails (for a reason unrelated to this site), the files are already gone and are not restored, the DB row stays with status `error`, nginx still serves the site from memory, and every retry repeats the same failure. `save_website` writes the new spec to the DB before applying, so a failed apply leaves the DB describing a config that is not on disk (`apply_status = error`). That desired-state model is valid but should be explicit in the UI ("pending: last apply failed"), and the previous spec should be kept so the user can revert.

**Armilore already does well (better than AcePanel):** test before reload plus rollback on every apply (AcePanel's site update has neither, `ace:internal/biz/website.go Update`); atomic fsync'd writes (AcePanel uses `os.WriteFile`, `ace:pkg/webserver/nginx/vhost.go baseVhost.Save`); a mutation lock (AcePanel has none for websites); strict validation of everything rendered into nginx (AcePanel trusts admins); docroot confinement; deterministic rendering with unit tests (`arm:src/site_config.rs` tests); dotfile deny and `server_tokens off` in every vhost.

### 4.6 File management (admin only)

**Armilore today:** browse, read, create, save, rename, delete-to-recovery, restore; SHA-256 revision check; 2 MiB UTF-8 limit; refuses symlinks, hard-linked and setuid/setgid files on save; preserves owner and mode; recovery bin under `panel/data/recovery` (`arm:src/handlers/files.rs resolve, edit, keep, entry`).

**AcePanel does better:** upload (temp + rename) and resumable chunked upload with hashes, download, remote download, compress/extract as cancellable tasks, chmod/chown, search, size, log tail/follow, share links (section 3f).

**Armilore risks:**

- Delete moves the item into the recovery bin with `fs::rename`, which fails across filesystems ("unable to move to recovery on this filesystem", `keep`), so files on other mounts (`/home`, `/data`, Docker volumes) cannot be deleted at all.
- The bin has no retention or size cap; deleting a large tree keeps all of it.
- Protection covers only `/` and the ancestors of the bin (`edit`: `path!=root && !bin.starts_with(&path)`). The live `panel/data/armilore.db`, `panel/conf/panel.json` and the panel certificate can be deleted or renamed; the next start then creates an empty DB and new random admin credentials. AcePanel has the same blind spot for descendants (`ace:internal/service/file.go protectedPath`).

**Adopt:** upload via temp file + rename in the target directory with size limits; chunked upload later; download with `Content-Disposition`; compress/extract as tasks with argv (no shell strings); chmod/chown; a search with limits; for delete, recycle when on the same filesystem and otherwise require an explicit "permanent delete" confirmation; retention by age and total size for the bin; a deny-list covering panel data/conf/cert directories and their contents, plus `/proc`, `/sys`, `/dev`, `/boot`.

**Armilore already does well:** optimistic concurrency, recovery copies of the previous content on every save, atomic replace, symlink refusal (AcePanel has none of these).

### 4.7 Schedules and backups

**Armilore today:** a 5-field UTC cron parser with Vixie day-of-month/day-of-week semantics (`arm:src/jobs.rs Cron::parse, matches, next`); per-minute idempotency through `schedule_runs(schedule_id, minute)`; `active_from` so an edited schedule never fires in the same minute; actions `backup` and `verify` only; a process-wide backup lease; snapshots via `VACUUM INTO` into a temp file, `journal_mode=DELETE`, `secure_delete`, sessions deleted from the copy, `integrity_check`, fsync, SHA-256, publish by hard link; retention per schedule that deletes only files whose digest still matches (`snapshot`); verification checks digest, integrity and expected tables (`verify`).

**AcePanel does better:** restore and repair (`ace:internal/data/backup_panel.go FixPanel, restorePanel`); more backup types and remote storages with `.partial` + rename and exact-name retention (`ace:internal/data/backup.go upload, clearExpired`); free-space pre-check (`ace:pkg/storage/local.go preCheck`); failure notifications (`ace:internal/biz/backup.go notifyFailure`); time zones (system crontab uses the host zone); overlap control (`flock`) and failure reports for user crons (`ace:internal/data/cron.go generateWrapper`).

**Adopt:** `armilore restore <file>` as a CLI that requires the service to be stopped (or a "restore on next start" marker), verifies the file, keeps the current DB as `*.pre-restore`, swaps, and runs migrations; a free-space check before snapshots; a time zone per schedule (chrono-tz); failure notifications once notifications exist.

**Armilore already does well:** in-process scheduler with minute-level dedupe (AcePanel edits crontab and restarts cron); verified snapshots with session scrubbing and digest-checked retention (AcePanel's panel backup is a plain tar of a `VACUUM INTO` copy with no verification).

### 4.8 Read-only host views and records (containers, firewall, nodes, DB profiles, audit log)

**Armilore today:** `docker ps -a` through the CLI without a timeout (`arm:src/handlers/ops.rs list_containers`); firewall snapshot from ufw/firewalld/iptables/ip6tables/nft with 3-second timeouts and a 256 KiB cap, parsing iptables `-A INPUT` lines (`firewall_status`); node records without validation (`create_node`); DB connection profiles with plaintext passwords and no engine/port validation (`save_db_profile`); the latest 120 audit rows (`list_operation_logs`).

**AcePanel does better:** Docker through the Engine API socket (`ace:internal/data/container.go dockerRepo.client`) with full lifecycle; firewall writes with serialization and compensation (section 3h); encrypted DB server passwords with connectivity probes (`ace:internal/biz/database_server.go`); log filtering by date, level and keyword (`ace:internal/data/log.go List`).

**Armilore bugs:** `Database::log_operation` hard-codes `auth_type = 'session'`, so actions done with API tokens are recorded as session actions (`arm:src/db.rs log_operation`); the audit table has no retention.

**Adopt:** `bollard` for Docker with timeouts; validation for nodes and DB profiles (host syntax, port range, engine enum); encrypted profile passwords; audit filters (actor, resource, status, date range), pagination, retention, and the real auth type.

**Armilore already does well:** firewall inspection tolerates missing tools and hung commands; nothing in this area mutates the host yet.

### 4.9 Terminal

**Armilore today:** admin session only, tokens and requests without `Origin` refused, Linux non-dev only; `bash -i` over pipes; stdout and stderr read with `lines()` and sent as text frames; session re-validated every 5 s (`arm:src/handlers/ops.rs terminal_ws, handle_terminal_socket`).

**AcePanel does better:** a real PTY with resize, binary frames, ping/pong control messages, process-group termination with SIGTERM then SIGKILL, WebSocket keepalive (section 3g).

**Armilore issues:** line-based reading means a prompt or any output without a trailing newline (e.g. `password:` prompts, progress bars) never reaches the browser until a newline arrives; there is no TTY, so `vim`, `top`, `less` and job control do not work; on disconnect `child.kill()` signals only `bash`, so processes started in the shell survive.

**Adopt:** `portable-pty` or `pty-process` (tokio) with a new session/process group; binary frames for output; a JSON control channel for resize and ping; on close SIGHUP/SIGTERM to the group and SIGKILL after a grace period; keep the 5-second re-authentication, which AcePanel lacks.

### 4.10 MCP

**Armilore today:** an enable flag, key CRUD with expiry, a static tool list; no RPC endpoint, `mcp_logs` never written (`arm:src/handlers/ops.rs mcp_status, create_mcp_key`).

**AcePanel:** has no MCP. The relevant lessons are indirect: AcePanel's HMAC token design (signed requests, timestamp window, IP allowlist, owner binding) is a good template for MCP keys, and its route table would make it easy to expose an allowlisted subset of endpoints as tools with the same validation.

### 4.11 Frontend and i18n (backend side)

**Armilore today:** English error strings from the backend (e.g. `"primary_domain is already in use"` in `arm:src/handlers/websites.rs save_website`), dictionaries in the SPA.

**AcePanel:** server-side gettext with one panel-wide locale (`ace:internal/bootstrap/t.go`); validation messages with translated field names (`ace:internal/request/attributes.go`).

**Adopt:** error codes plus parameters in the API envelope so the SPA translates per user; keep English text for logs and API clients.

---

## 5. Recommendations

Effort: S ≈ up to 1 day, M ≈ 2–5 days, L ≈ 1–3 weeks, for one developer familiar with the codebase.

### P0: correctness or safety of shipped features, or the cheapest roadmap unblockers

| # | Recommendation | Value | Effort | Read in AcePanel | Change in Armilore |
| --- | --- | --- | --- | --- | --- |
| P0-1 | Parse and validate every certificate and key before storing or writing: PEM parse, key matches the certificate's public key, SANs/issuer/not_before/not_after taken from the certificate, refuse expired or not-yet-valid panel certs; write PEMs atomically with 0600. | A mismatched or malformed upload currently bricks HTTPS at the next start (`RustlsConfig::from_pem_file` fails in `arm:src/main.rs run_server`) and stores a fabricated expiry. Prerequisite for ACME and site bindings. | S | `ace:internal/biz/cert.go CertUsecase.loadUploaded, Upload`; `ace:pkg/cert/cert.go ParseCert, ParseKey, Match, SANs`; `ace:internal/biz/setting.go UpdatePanel, UpdateCert` | `arm:src/handlers/auth.rs manage_panel_cert`; `arm:src/handlers/websites.rs create_certificate`; `arm:src/tls.rs ensure_panel_cert` |
| P0-2 | Lockout recovery: CLI `mfa disable --username`, `tls off`, `bind-domain off`, `listen <addr>`; refuse enabling bind domain unless the current request Host matches it. | Today a lost authenticator, a wrong bind domain or a broken TLS cert locks the admin out with no supported way back. | S | `ace:internal/command/user.go` (`2fa`), `https.go` (`off`), `entrance.go` (`bind-domain off`), `panel.go` (`port`); `ace:internal/service/cli_user.go`, `cli_https.go`, `cli_entrance.go`, `cli_panel.go` | `arm:src/main.rs Commands`; `arm:src/handlers/auth.rs update_panel_access` |
| P0-3 | Add a catch-all default server (`listen 80 default_server; server_name _; return 444` or a default page; later `ssl_reject_handshake on` on 443) and the `map $http_upgrade $connection_upgrade` block to the managed nginx config; disable sites by rendering a stop page that keeps `/.well-known/acme-challenge/` instead of removing the link. | Disabled and unknown hostnames are currently served by whichever site nginx loaded first. | S | `ace:pkg/webserver/nginx/dialect.go defaultSiteContent, WriteDefaultSite`; `ace:pkg/webserver/nginx/vhost.go baseVhost.SetEnable`; `ace:pkg/webserver/types/fragment.go SetEnableWith` | `arm:src/site_config.rs render_nginx_site`; `arm:src/handlers/websites.rs set_site_enabled, attempt_apply`; `store:apps/nginx/scripts/standalone.sh write_default_nginx_conf` |
| P0-4 | Task runner hardening: one serial lane for mutating actions (install/upgrade/uninstall/start/stop/restart), process groups with SIGTERM→SIGKILL on timeout and cancel, a `POST /tasks/{id}/cancel`, dedupe keys. | Prevents dpkg-lock collisions between packages and orphaned processes after timeouts; gives the admin a way to stop a runaway install. | M | `ace:internal/taskqueue/runner.go Runner.Run, processNext, execute, watch, runCancelShell, clearZombie`; `ace:pkg/shell/exec.go Command`; `ace:internal/data/task.go Push, Cancel` | `arm:src/handlers/apps.rs run_task, execute_action` |
| P0-5 | Drive the web server from the appstore `driver` block: parse `driver` and `alternatives[].driver`, take dirs/file pattern from it, run `run.sh <test_action>`/`<reload_action>` (which also covers the system-nginx include check), hide and refuse features not listed in `features`. Put it behind a `WebServerDriver` trait (section 3a). | The cheapest step toward the roadmap's system Nginx and Caddy drivers; removes hard-coded paths. | M | `ace:pkg/webserver/webserver.go Get, Dialect.Reload, ReloadIfRunning, Test`; `ace:pkg/webserver/types/dialect.go Dialect, Features`; `ace:internal/data/website_helper.go websiteRepo.dialect`; `ace:AGENTS.md` (unsupported items: hide in UI, never write) | `arm:src/store.rs RawManifest`; `arm:src/site_config.rs NginxPaths::from_root`; `arm:src/handlers/websites.rs nginx_runtime, run_nginx`; `store:apps/nginx/data.yml`; `store:apps/nginx/scripts/system.sh test_system` |
| P0-6 | Versioned migrations: a `schema_migrations(id TEXT PRIMARY KEY, applied_at)` table (or `PRAGMA user_version`) with an ordered list of transactional steps; convert the current ad-hoc `ALTER`/`pragma_table_info` checks into step 1–2. | Every roadmap item adds columns; doing it now avoids a messy upgrade path later. | S | `ace:internal/migration/v1.go`, `migration.go`; `ace:internal/bootstrap/db.go NewMigrate`; `ace:internal/app/ace.go Ace.Run`; `ace:internal/app/cli.go Cli.Run` | `arm:src/db.rs Database::migrate` |
| P0-7 | Bind API tokens to their creator: `owner_id` with `ON DELETE CASCADE`, effective role = min(token scope, owner's current role), owner must be enabled, `expires_at`, optional CIDR allowlist, throttle `last_used_at` writes to once a minute. | Tokens of deleted or demoted admins currently keep full access. | S | `ace:internal/biz/user_token.go UserToken`; `ace:internal/data/user_token.go ValidateReq`; `ace:internal/data/user.go userRepo.Delete` | `arm:src/auth.rs authenticate_request`; `arm:src/db.rs` (`api_tokens`); `arm:src/handlers/ops.rs create_api_token, delete_member` |

### P1: high value next steps

| # | Recommendation | Value | Effort | Read in AcePanel | Change in Armilore |
| --- | --- | --- | --- | --- | --- |
| P1-1 | Website apply semantics: always test; reload only when running, otherwise report "applied, nginx stopped"; restore removed files when the post-delete test fails; proxy defaults (`Host $proxy_host` for external domains, upgrade headers); default `index.html` if absent; keep the previous spec so a failed apply can be reverted. | Makes the shipped apply loop usable on real hosts and keeps disk, DB and nginx consistent. | M | `ace:pkg/webserver/webserver.go ReloadIfRunning`; `ace:internal/data/website_rebuild.go backupConfig, restoreConfig`; `ace:internal/data/website.go UpdateDefaultSite, Create`; `ace:pkg/webserver/types/proxy.go DefaultProxyHost`; `ace:pkg/webserver/nginx/proxy.go builtinHeaders` | `arm:src/handlers/websites.rs attempt_apply, cleanup_site_files, save_website`; `arm:src/site_config.rs render_nginx_site` |
| P1-2 | Streamed task logs: write output to `panel/logs/tasks/<id>.log` while running, follow over WebSocket, parse `[progress] NN`, keep a tail in the DB; retention for task rows and logs. | Long installs become observable; fixes the 512 KiB in-memory cap. | M | `ace:internal/taskqueue/runner.go execute`; `ace:pkg/shell/exec.go execWithLog`; `ace:internal/service/ws.go Follow`; `ace:internal/data/task.go Delete` | `arm:src/handlers/apps.rs execute_action, combine_output, list_tasks` |
| P1-3 | ACME: accounts, HTTP-01 through a shared webroot location in every vhost, DNS-01 (Cloudflare first) with alias support and propagation polling, ARI-based daily renewal, deploy + reload-if-running, discard the new cert and re-bind the old one on failure, failure notifications. | Core roadmap item ("网站与 HTTPS"). | L | `ace:pkg/acme/acme.go, client.go, solvers.go`; `ace:internal/biz/cert.go ObtainAutoWithProgressCallback, RenewWithProgressCallback, prepareChallenge, issue, afterIssue, deploy`; `ace:internal/biz/cert_account.go register`; `ace:internal/job/cert_renew.go`; `ace:internal/biz/website.go ObtainCert, discardCert`; `ace:internal/data/cert.go HTTPConfs, RebindWebsite` | new `arm:src/acme.rs`; `arm:src/handlers/websites.rs`; `store:apps/nginx/templates/site.conf.tmpl` (webroot location) |
| P1-4 | Site HTTPS rendering: 443 listens (+HTTP/2, optional QUIC), certificate paths per site, protocols, HSTS, HTTP→HTTPS redirect that exempts ACME, `error_page 497`, turning HTTPS off drops TLS listens and unbinds the cert. | Pairs with P1-3. | M | `ace:pkg/webserver/nginx/vhost.go SetSSLConfig, ClearSSL, setHTTPSRedirect, SetListen`; `ace:pkg/webserver/listen.go MergeHTTPSListens, WithIPv6Listens`; `ace:internal/data/website.go applyUpdate` | `arm:src/site_config.rs`; `arm:src/handlers/websites.rs` |
| P1-5 | PTY terminal with resize, binary frames, ping, process-group close; keep the 5-second re-auth. | Roadmap item; fixes missing prompts and orphaned processes. | M | `ace:pkg/shell/pty.go NewPTYTurn, Pipe, Resize, Close`; `ace:pkg/shell/relay.go RelayInput`; `ace:internal/service/ws.go PTY, keepalive` | `arm:src/handlers/ops.rs handle_terminal_socket` |
| P1-6 | Encrypt secrets at rest with a key file outside the DB (e.g. `panel/conf/secret.key`, 0600): TOTP secrets, DB profile passwords, certificate private keys, future SSH/S3/DNS credentials. Accept legacy plaintext on read and re-encrypt on write. | DB snapshots in `backup/` currently contain these secrets in plaintext. README lists it as a known gap. | M | `ace:internal/biz/helper.go encryptFields, decryptFields`; hooks in `ace:internal/biz/user.go`, `user_token.go`, `database_server.go`, `backup_storage.go secrets`, `ssh.go`, `notify.go` | `arm:src/db.rs`; `arm:src/handlers/auth.rs mfa_action`; `arm:src/handlers/ops.rs save_db_profile`; `arm:src/handlers/websites.rs create_certificate` |
| P1-7 | Firewall management with a confirm-or-rollback timer: apply returns a rollback closure, verify, wait N seconds for confirmation from the same session, otherwise roll back; one pending change at a time; serialize all backend calls; add-then-remove when changing a rule; open the panel port before changing `listen`. | Roadmap item "可管理的防火墙规则（确认失败回滚）" without lockouts. | M | `ace:pkg/network/network.go Service.Update, Confirm, Rollback, expire, take`; `ace:internal/service/toolbox_network.go`; `ace:pkg/firewall/firewall.go lockedFirewall, OpenPort, mergeRules`; `ace:pkg/firewall/ufw.go add, addCmd`; `ace:internal/service/firewall.go replaceRule`; `ace:internal/biz/setting.go UpdatePanel` | `arm:src/handlers/ops.rs firewall_status` (new write endpoints) |
| P1-8 | Monitoring persistence and alert quality: 1-minute aggregates in `monitor.db` with retention; per-mount disk and per-device IO; NIC filtering; alert duration (consecutive samples), silence, per-mount targets; cheaper process refresh. | Fixes the reset-on-restart history, flapping alerts and wrong-disk alerts. | M | `ace:internal/job/monitoring.go`; `ace:internal/biz/monitor.go buildDetail, monitorSeries`; `ace:internal/data/helper.go openSharedDB`; `ace:internal/data/zstd.go`; `ace:internal/biz/alert.go AlertRule`; `ace:pkg/tools/tools.go IgnoredNIC` | `arm:src/telemetry.rs TelemetryService::new, evaluate_alerts` |
| P1-9 | Client IP and sessions: trusted proxies with right-to-left XFF; IPv6 /64 buckets for the login limiter; Origin check using the forwarded scheme for trusted peers; idle timeout with sliding renewal; failed-login audit rows. | Reverse-proxy deployments currently share one rate-limit bucket (a cheap lockout DoS) and fail the Origin check. | S | `ace:pkg/clientip/clientip.go FromRequest, Bucket, isTrusted`; `ace:internal/data/user_session.go Authenticate, deadline`; `ace:internal/middleware/must_login.go`; `ace:internal/service/user.go loginFailed` | `arm:src/router.rs entrance_guard`; `arm:src/handlers/mod.rs client_ip`; `arm:src/handlers/auth.rs login`; `arm:src/auth.rs lookup_session` |
| P1-10 | Graceful shutdown: handle SIGTERM/SIGINT, stop accepting, cancel or wait for running tasks and backups within a budget, mark the rest `interrupted`. | Prevents half-applied installs and half-written snapshots on `systemctl restart`. | S | `ace:internal/app/ace.go Ace.Run`; `ace:internal/taskqueue/runner.go Runner.Wait` | `arm:src/main.rs run_server`; `arm:src/jobs.rs` |
| P1-11 | Panel DB restore and repair: `armilore restore <file>` (service stopped, verify digest + integrity, keep `*.pre-restore`, swap, migrate) and a `doctor` command running `PRAGMA quick_check`. | README: backups "不能恢复". | M | `ace:internal/data/backup_panel.go FixPanel, quickCheck, restorePanel`; `ace:internal/command/restore.go`, `panel.go` (`fix`) | `arm:src/main.rs Commands`; `arm:src/jobs.rs verify` |
| P1-12 | File manager: upload via temp + rename with limits, download, compress/extract as tasks (argv), chmod/chown, search with limits; recycle only on the same filesystem, explicit permanent delete otherwise; bin retention; deny-list for panel data/conf/cert and pseudo filesystems. | Roadmap item and two shipped-feature bugs (cross-FS delete, deletable panel DB). | M | `ace:internal/service/file.go Upload, ChunkUpload*, Download, Compress, UnCompress, Permission, replaceFile, transfer, protectedPath`; `ace:pkg/io/compress.go`, `search.go` | `arm:src/handlers/files.rs edit, keep, resolve` |
| P1-13 | Audit log: record the real auth type (session/token/mcp/cli), log failures and denials, retention, filters and pagination. | Makes the audit log trustworthy; fixes the hard-coded `'session'`. | S | `ace:internal/biz/log.go`; `ace:internal/data/log.go List, Clean`; `ace:AGENTS.md` (logging conventions) | `arm:src/db.rs log_operation`; `arm:src/handlers/ops.rs list_operation_logs` |
| P1-14 | App reconcile and dependencies: run `detect` at start and after tasks to refresh `app_states`; `depends`/`conflicts` in `data.yml`, checked against installed ∪ queued. | Keeps the UI truthful after manual changes or interrupted tasks; prevents conflicting installs (e.g. standalone and system nginx). | M | `ace:internal/data/app.go PreCheck, syncDocker`; `ace:internal/biz/app.go do, pending`; `ace:pkg/types/app.go AggregateAppStatus` | `arm:src/store.rs`; `arm:src/handlers/apps.rs` |

### P2: later

| # | Recommendation | Effort | Read in AcePanel |
| --- | --- | --- | --- |
| P2-1 | Typed vhost model with per-feature fragment files and an nginx parser/renderer with golden tests, if Armilore ever needs to import or round-trip hand-written configs. | L | `ace:pkg/webserver/conf/*.go`; `ace:pkg/webserver/nginx/parser.go, export.go, vhost.go, data.go (order)`; `ace:pkg/webserver/nginx/testdata/*.golden` |
| P2-2 | PHP-FPM site type: socket per version, `open_basedir` via `.user.ini`, rewrite presets. | M | `ace:pkg/webserver/nginx/vhost.go phpVhost`; `ace:internal/data/website.go Create`; `ace:pkg/embed/rewrites/nginx/` |
| P2-3 | Redirects, map-based per-path basic auth (hashed passwords, not `{PLAIN}`), rate limit, real IP, site/shared custom snippets. | M | `ace:pkg/webserver/nginx/redirect.go, auth.go`; `ace:pkg/webserver/nginx/vhost.go SetRateLimit, SetRealIP`; `ace:internal/data/website_helper.go saveCustomConfigs` |
| P2-4 | Site/DB backups, remote storages (S3/SFTP/WebDAV) with `.partial` + rename, exact-name retention, free-space checks, restore with staged atomic swap. | L | `ace:internal/data/backup.go, backup_archive.go, backup_database.go`; `ace:pkg/storage/**` |
| P2-5 | Notifications (SMTP first) with per-event settings, used by tasks, backups, cert renewal, alerts, login failures. | M | `ace:internal/biz/notify.go`; `ace:pkg/notify/*.go` |
| P2-6 | Docker through the Engine API (`bollard`) with timeouts; Compose projects. | M | `ace:internal/data/container*.go`; `ace:pkg/docker/*.go` |
| P2-7 | Schedules: time zone per schedule, overlap policy (skip if running), shell/URL job types run through the task runner. | M | `ace:internal/data/cron.go generateWrapper, AddToSystem`; `ace:internal/rule/cron.go`; `ace:internal/bootstrap/cron.go` (`SkipIfRunning`) |
| P2-8 | OpenAPI generated from the route table (`utoipa`), served only in dev. | S–M | `ace:internal/route/route.go Describe, SpecJSON`; `ace:internal/bootstrap/http.go NewRouter` |
| P2-9 | Health registry surfaced on the dashboard (DB maintenance failures, stopped web server, expiring certs). | S | `ace:internal/app/health.go`; `ace:internal/job/panel_task.go vacuum` |
| P2-10 | Website traffic stats from a JSON access-log format. | L | `ace:pkg/webserver/nginx/dialect.go StatConf`; `ace:pkg/websitestat` |
| P2-11 | Website expiry date with automatic disable and notification. | S | `ace:internal/job/website_expire.go` |
| P2-12 | Saved SSH hosts with host-key pinning (AcePanel ignores host keys) and file transfer. | M | `ace:pkg/ssh/ssh.go` (the counter-example), `ace:internal/service/ws.go Session, SSHTransfer` |
| P2-13 | App config editors declared in `data.yml` (file, syntax, field list) with test → write → apply → rollback, and field-level edits like `confval`. | M | `ace:internal/apps/common/common.go WriteConfig, WriteTune` (adds rollback they lack); `ace:internal/apps/confval/*.go` |

---

## 6. Armilore bugs and risks noticed

Ordered roughly by impact. Each item names the code that shows it.

1. **Panel certificate upload can brick startup.** `manage_panel_cert` accepts any text containing `BEGIN CERTIFICATE` and `PRIVATE KEY` and writes it with `fs::write` (`arm:src/handlers/auth.rs manage_panel_cert`). A malformed or mismatched pair makes `RustlsConfig::from_pem_file` fail at the next start (`arm:src/main.rs run_server`), and there is no CLI to disable TLS. Same unchecked write in `ensure_panel_cert` for generated keys, with default file permissions (the directory is 0700) (`arm:src/tls.rs`).
2. **Fabricated certificate metadata.** Manual certificates get `not_before = now`, `not_after = now + 365 days`, and the client-supplied domain list, without parsing the certificate or checking the key (`arm:src/handlers/websites.rs create_certificate`). `ensure_panel_cert` returns a fake 20-year expiry for an existing cert (`arm:src/tls.rs`).
3. **Lockout paths without recovery.** `reset-password` does not clear MFA (`arm:src/main.rs`, `Commands::ResetPassword`); enabling bind domain is not checked against the current Host (`arm:src/handlers/auth.rs update_panel_access`); no CLI disables bind domain or TLS.
4. **Disabled or unknown hostnames are served by another site.** Disable removes the `sites-enabled` link (`arm:src/handlers/websites.rs set_site_enabled`), and the managed `nginx.conf` has no default server (`store:apps/nginx/scripts/standalone.sh write_default_nginx_conf`).
5. **API tokens outlive their creator.** No owner column, no expiry, role taken from scope, not removed when a member is deleted (`arm:src/auth.rs authenticate_request`; `arm:src/handlers/ops.rs create_api_token, delete_member`).
6. **App tasks: concurrency, orphans, invisible progress.** Different packages run at the same time; timeouts kill only `bash`; output appears only at exit; no cancel (`arm:src/handlers/apps.rs run_task, execute_action`).
7. **Site apply needs a running nginx.** `nginx -s reload` fails when the master is stopped, which rolls back every create/update (`arm:src/handlers/websites.rs run_nginx, attempt_apply`). Separately, `-s reload` exiting 0 only means the signal was sent; a reload that fails later (for example a port already in use) is visible only in nginx's error log.
8. **Delete is not transactional.** Files are removed before `nginx -t`; on failure they are not restored and retries keep failing (`arm:src/handlers/websites.rs cleanup_site_files`).
9. **Proxy sites break WebSocket apps and vhost-based upstreams.** No upgrade headers; `Host $host` always (`arm:src/site_config.rs render_nginx_site`).
10. **The appstore `driver` block and `site.conf.tmpl` are ignored.** Hard-coded standalone paths; the template is Go-template syntax the Rust side does not render (`arm:src/store.rs RawManifest`; `arm:src/site_config.rs NginxPaths`; `store:apps/nginx/data.yml`, `templates/site.conf.tmpl`).
11. **Reverse-proxy deployments.** Client IP is always the TCP peer, so the login limiter (10/min) is shared by everyone behind a proxy; the Origin check compares against the panel's own scheme, so a TLS-terminating proxy breaks browser writes (`arm:src/router.rs entrance_guard`; `arm:src/handlers/mod.rs client_ip`; `arm:src/handlers/auth.rs login`). IPv6 clients are limited per address, not per /64.
12. **Secrets in plaintext, including inside backups.** `users.mfa_secret`, `database_profiles.password`, `certificates.key_pem`; snapshots scrub sessions only (`arm:src/jobs.rs snapshot`).
13. **File manager edge cases.** Cross-filesystem delete fails; the recovery bin grows without bounds; the live DB/config/cert files can be deleted or renamed (`arm:src/handlers/files.rs edit, keep`).
14. **Terminal over pipes.** Output without a trailing newline is withheld; no TTY; child processes survive disconnects (`arm:src/handlers/ops.rs handle_terminal_socket`).
15. **Monitoring accuracy.** Disk alert uses the first listed disk; no hysteresis; network rates include loopback and container interfaces; disk IO always 0; full process refresh every 5 s (`arm:src/telemetry.rs`).
16. **Audit log.** `auth_type` is always `'session'`; failed logins are not recorded; no retention (`arm:src/db.rs log_operation`; `arm:src/handlers/auth.rs login`).
17. **No graceful shutdown.** Running tasks and backups are killed on restart (`arm:src/main.rs run_server`).
18. **Migrations without versions.** Ad-hoc `CREATE TABLE IF NOT EXISTS` plus a one-off `pragma_table_info` check (`arm:src/db.rs migrate`).
19. **Sessions.** 7-day absolute lifetime with no idle timeout; `client_ip` stored but unused (`arm:src/auth.rs`). TOTP codes can be replayed within their window (`arm:src/handlers/auth.rs verify_totp_code`).
20. **Inconsistent and missing validation.** `create_member` accepts 8-character passwords (12 elsewhere) and any username of 3+ bytes (`arm:src/handlers/ops.rs create_member`); `create_node` and `save_db_profile` validate almost nothing (`arm:src/handlers/ops.rs`).
21. **`list_containers` has no timeout.** A hung Docker daemon hangs the request (`arm:src/handlers/ops.rs list_containers`).
22. **Schedules are UTC only.** `Cron::matches` evaluates in UTC (`arm:src/jobs.rs`); users will expect local time.

---

## Appendix: AcePanel files most worth reading

- Architecture: `ace:AGENTS.md`; `ace:internal/route/route.go`; `ace:internal/service/helper.go`; `ace:internal/middleware/*.go`; `ace:internal/bootstrap/*.go`; `ace:internal/app/ace.go`.
- Task queue: `ace:internal/taskqueue/runner.go`; `ace:internal/data/task.go`; `ace:pkg/shell/exec.go`.
- Web server: `ace:pkg/webserver/webserver.go`; `ace:pkg/webserver/types/*.go`; `ace:pkg/webserver/nginx/*.go`; `ace:internal/data/website.go`, `website_helper.go`, `website_rebuild.go`; golden outputs in `ace:pkg/webserver/nginx/testdata/`.
- Certificates: `ace:pkg/acme/*.go`; `ace:internal/biz/cert.go`; `ace:internal/data/cert.go`; `ace:internal/job/cert_renew.go`.
- Safety patterns: `ace:pkg/network/network.go` (confirm-or-rollback); `ace:internal/data/backup.go upload`; `ace:internal/service/file.go Upload, ChunkUpload*`; `ace:internal/biz/helper.go encryptFields`; `ace:pkg/clientip/clientip.go`.
