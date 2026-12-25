# 1Panel v2 backend: what Armilore should learn

Research notes, read-only. No builds were run and no repository files were changed.

- **1Panel**: `d:\Projects\Github\1Panel`, branch `dev-v2`, commit `dfc2a70` (2026-11-22, "fix(php): check FPM independently of Supervisor group names"). Go, Gin, GORM on pure-Go SQLite.
- **Armilore**: `d:\Projects\Github\armilore`, commit `cb50c51` ("feat: add transactional Nginx website config apply").
- Catalogs: `d:\Projects\Github\appstore` (1Panel format, 269 apps) and `d:\Projects\Github\armilore-appstore` (Schema v1, 15 entries).

Conventions in this file:

- Paths are relative to each repository root: `1Panel/...`, `armilore/...`.
- `L<n>` is the line of the declaration at the commits above. Where no line is given, search the file for the function name.
- Only the community edition is visible. RBAC, multi-node proxying, LDAP/OIDC/SAML and the WAF live in `xpack`/enterprise code that is stubbed out (`1Panel/core/utils/xpack/community.go`, `1Panel/core/utils/xpack/helper/auth_helper.go:CoreRBACMiddlewares` returns `nil`).

---

## 0. Summary

1Panel is two root processes: **core** (HTTP front door, login, sessions, settings, logs, upgrade, MCP gateway) and **agent** (every host operation). Core reverse-proxies `/api/v2/*` to the local agent over a 0600 unix socket, or to a remote node's agent over mutual TLS. Inside each process the code is router → handler (bind + validate + envelope) → service → repo (GORM) → model, with long operations wrapped in a **task** object that writes a per-task log file, runs sub-steps with retry/timeout/rollback, and is polled by the UI.

The parts most worth copying into Armilore are not the big features but the safety plumbing around them:

1. The app **upgrade phase machine** with staging, file snapshot, pre-upgrade backup and phase-aware rollback (`agent/app/service/app_upgrade.go`).
2. The **created-files journal** used when creating websites (`agent/app/service/website_utils.go:websiteCreateFiles`), which rolls back only what this attempt created, checked by inode identity.
3. **Startup reconciliation** of every in-flight state: tasks, app installs, cron records, backup records, snapshots, SSL "applying" (`agent/init/hook/hook.go`, `agent/init/business/business.go`, `agent/app/service/app_operation_status.go`).
4. **Compare-and-set status updates** instead of check-then-act (`agent/app/repo/website_ssl.go:TryMarkApplying`, `agent/app/repo/app_detail.go:MarkDownloaded`).
5. **Process groups**: every external command runs with `Setpgid` and timeouts kill the whole group (`agent/utils/cmd/cmdx.go:run`).
6. **Validation before cutover** of panel TLS material and ports (`core/app/service/setting.go:UpdateSSL`, `UpdatePort`).
7. **Lock-out escape hatches** in the CLI (`core/cmd/server/cmd/reset.go`).

Armilore is already stronger than 1Panel in several places: Argon2id instead of reversible password storage, persistent hashed sessions, server-side validation of app parameters, secrets via stdin, id-based Nginx file names with atomic writes, optimistic-concurrency file saves, and idempotent cron slots. The gaps are mostly the safety plumbing above, plus TLS/certificate validation and process control in features Armilore already ships.

---

## 1. Architecture

### 1.1 The core/agent split

**What runs where**

| Process | Responsibilities | Databases |
| --- | --- | --- |
| core (`1Panel/core`) | Listener on the panel port (HTTP, HTTPS or "mux"), SPA static files, login/MFA/passkey, sessions, API keys, settings, login and operation logs, backup accounts (core side), script/command library, upgrade, MCP gateway | `core.db` |
| agent (`1Panel/agent`) | Apps, websites/OpenResty, SSL, runtimes, databases, containers, files, terminal, cron, backups, firewall, monitoring, toolbox, AI, VMs | `agent.db`, `task.db`, `monitor.db`, `gpu_monitor.db`, `alert.db` (`agent/init/db/db.go:Init`) |

**Transport between them**

- Local node: when `global.IsMaster`, the agent listens on the unix socket `/etc/1panel/agent.sock`. It creates `/etc/1panel` as 0700, chmods the socket to 0600 and refuses to start if the owner uid differs from its own euid (`agent/server/server.go:prepareMasterSocketDir`, `secureMasterSocket`, `Start`). Because the socket is 0600 and owner-checked, core must run as the same uid (root). The split is about topology, not privilege separation.
- Remote node: the agent listens on `0.0.0.0:<NodePort>` with a server certificate stored AES-encrypted in its settings (`ServerCrt`/`ServerKey`), `tls.RequireAndVerifyClientCert`, and a client-CA pool from setting `RootCrt` (`agent/server/server.go:Start`). Middleware `Certificate()` drops the TCP connection with `SO_LINGER 0` if xpack's certificate check fails, and rejects requests whose `Proxy-Id` header differs from `/etc/1panel/.nodeProxyID` when that file exists (for MCP transport the file is mandatory) (`agent/middleware/certificate.go:Certificate`, `CloseDirectly`).
- The agent trusts identity headers set by core (`X-Panel-User`, `CurrentNode`, terminal identity headers). That is acceptable only because the socket is root-only or the peer is mTLS-authenticated.

**Forwarding mechanism** (`core/init/router/proxy.go:Proxy` L41)

1. Strip headers that only core may set (`X-1Panel-VM-Limit`, terminal and MCP forwarded headers).
2. `middleware.ShouldProxyToAgent` (`core/middleware/helper.go`): everything under `/api/v2/` is proxied except `/api/v2/core/*` (but `/api/v2/core/xpack/*` is proxied).
3. Pick the node from query `operateNode` or header `CurrentNode`; empty or `local` means the local agent.
4. Require a session (`checkSession` L191, which also slides the session expiry) unless the request was API-key authenticated or is a public file-share call.
5. Forward the operator name as `X-Panel-User` for the agent's audit trail.
6. Reject internal-only agent endpoints such as `/api/v2/internal/*`, `/api/v2/hosts/firewall/port` (`isInternalOnlyAgentEndpoint` L164).
7. Local: `httputil.ReverseProxy` whose transport dials the unix socket (`core/init/proxy/proxy.go:Init` L23, `newLocalAgentProxy` L40). Remote: `xpack.MultiNodeProvider.Proxy` (community build: local only, `core/utils/xpack/helper/multi_node_helper.go:Proxy`).

Core also calls the agent directly for internal RPC through `proxy_local.NewLocalClient` (`core/utils/req_helper/proxy_local/req_to_local.go`). Example: `core/app/service/setting.go:UpdateSSL` L450 asks the agent's `/api/v2/websites/ca/obtain` to issue the panel certificate. The reverse direction (agent → core) is a loopback call carrying `X-Panel-Local-Token`, accepted only for a short path allowlist (`core/middleware/ip_limit.go:isLocalSyncRequest`).

**Why the split exists:** the same agent API serves the local host and remote nodes; core can manage many agents (pro edition), and the UI talks to one origin. It also lets core keep serving login and settings while an agent restarts.

**For Armilore:** stay a single binary for now, but keep host operations behind a service boundary (plain request/response structs in modules that do not touch `HeaderMap` or Axum types). A later `armilore agent` can then expose the same handlers over `tokio::net::UnixListener` locally and over rustls with `WebPkiClientVerifier` for remote nodes. Pin each node by certificate fingerprint and node id, as 1Panel does with `Proxy-Id`, not just "signed by our CA".

### 1.2 Layers and dependency flow

```
router (agent/router/ro_*.go, core/router/*.go)
  -> api/v2 handler (method on BaseApi; bind, validate, call service, write envelope)
    -> service (business logic; builds task.Task; calls docker/compose/nginx/firewall utils; calls other services)
      -> repo (GORM; functional options repo.DBOption; tx carried in context)
        -> model (GORM structs; one SQLite file per concern)
utils/* : docker, compose, nginx parser+AST, firewall adapters, cloud_storage, ssl (lego), files, cmd, encrypt, terminal
global  : DB handles, CONF, Cron, I18n, LOG, task cancel registry
```

- Services are package-level singletons created in `agent/app/api/v2/entry.go`.
- Repos take options like `repo.WithByID(id)`, `repo.WithByName(n)` (`agent/app/repo/common.go`). Transactions: `helper.GetTxAndContext()` puts a `*gorm.DB` transaction into a `context.Context`; repos call `getTx(ctx)` (`agent/app/api/v2/helper/helper.go:GetTxAndContext`).
- Services call each other directly. Cross-module consistency is handled in service code, for example changing an app's port rewrites the proxy of the website bound to it (`agent/app/service/app_install.go:UpdateWithBeforeRestart` L483).
- Extension seam: interfaces such as `xpack.AuthProvider` and `xpack.MultiNodeProvider` with community stubs picked by Go build tags.

**Rust mapping:** one Axum `Router` per module mounted with `nest`; typed request structs validated with `validator` or `garde`; services as structs holding `AppState`; repo functions that take `&rusqlite::Transaction`. Replace Armilore's single `Mutex<Connection>` (`armilore/src/db.rs:Database::with_conn` L27) with a small pool (`r2d2_sqlite` or `deadpool-sqlite`) and run DB work in `spawn_blocking`. Model the xpack seam as traits or Cargo features if a pro tier is ever needed.

### 1.3 How an endpoint is declared

Example, app install:

- Route: `agent/router/ro_app.go:InitRouter` → `appRouter.POST("/install", baseApi.InstallApp)`.
- Handler: `agent/app/api/v2/app.go:InstallApp` → `helper.CheckBindAndValidate(&req, c)` → `appService.Install(req, true)` → `helper.SuccessWithData(c, install)` or `helper.InternalServer(c, err)`.
- Binding/validation: `CheckBindAndValidate` runs `c.ShouldBindJSON` then `global.VALID.Struct(req)` with go-playground validator tags (`validate:"required"`, `oneof=...`). Custom rules `name`, `ip`, `password` (8–30 chars, letter and digit) are registered in `agent/init/validator/validator.go:Init`.
- Style: almost every call is `POST` with a JSON body, including searches and deletes; `GET` for simple reads, downloads and websockets. Paging uses `dto.PageInfo{page,pageSize}` and `dto.PageResult{total,items}` (`agent/app/dto/common_req.go`, `common_res.go`).
- Envelope: `dto.Response{code, errorCode?, message, data}` (`agent/app/dto/common_res.go`). Business errors are written with **HTTP 200** and `code` 400/500 (`helper.ErrorWithDetail` calls `ctx.JSON(http.StatusOK, res)`). Special codes: 313 password expired, 407 system busy, 401 via `BadAuth`, 403 for CSRF.
- Errors: `buserr.BusinessError{Msg (i18n key), Detail, Map, Err}`; `Error()` localizes through `i18n.GetErrMsg`, falling back to the wrapped error (`agent/buserr/errors.go`). Constructors: `New`, `WithDetail`, `WithErr`, `WithMap`, `WithName`, `WithNameAndErr`.
- i18n: go-i18n bundles from `agent/i18n/lang/*.yaml` (12 languages), template data like `{{ .name }}` (`agent/i18n/i18n.go`).
- Audit metadata lives in the Swagger comment: `// @x-panel-log {"bodyKeys":["name"],"formatZH":"安装应用 [name]","formatEN":"Install app [name]"}`. It is compiled into `docs.XLogJson` and read by core's operation-log middleware (§1.4).
- Large responses are gzipped manually (`helper.SuccessWithDataGzipped`).

**Copy:** a typed error enum carrying a stable code plus parameters (for example `AppError::PortInUse { port }` with `code = "ErrPortInUsed"`), localized when rendered from the request's `Accept-Language`; declarative audit metadata per route.
**Don't copy:** HTTP 200 for failures (Armilore's real status codes in `armilore/src/handlers/mod.rs:ApiError` are better for API and MCP clients); the global localizer (see §1.7).

### 1.4 Middleware

Core's global chain, in order (`core/init/router/router.go:Routers` L71–L104):

| # | Middleware | Behavior |
| --- | --- | --- |
| 1 | `AuditClientIP` | Stores the audit client IP in the Gin context |
| 2 | `MCPErrorMetadata`, `MCPTokenBoundary`, `MCPAPIIdentity` | MCP request identity and isolation |
| 3 | `i18n.UseI18n` | Picks language from `Accept-Language` or the DB |
| 4 | `WhiteAllow` | `AllowIPs` allowlist (IP or CIDR). Client IP comes from `X-Forwarded-For`/`X-Real-IP` only when the TCP peer is in `AllowIPTrustedProxies` (`core/middleware/ip_limit.go`, `core/utils/common/trusted_proxy.go:ResolveClientIP`) |
| 5 | `BindDomain` | `Host` without port must equal setting `BindDomain` (`core/middleware/bind_domain.go`) |
| 6 | static + swagger | SPA assets; swagger behind `SessionAuth` |
| 7 | `DemoHandle` (demo only) | Explicit (method, path) allowlist for mutating calls (`core/middleware/demo_handle.go`) |
| 8 | `FrontendFallback`, `WebSocketOriginGuard` | WS upgrades need `Sec-Fetch-Site: same-origin` when present, exactly one `Origin`, scheme http/https, host equal to `Host`, no path/query (`core/middleware/websocket_origin.go`) |
| 9 | `OperationLog` | Audit trail, below |
| 10 | `GlobalLoading` | Rejects everything with code 407 while setting `SystemStatus` ≠ `Free`, for example during upgrade (`core/middleware/loading.go`) |
| 11 | `CoreAPIAuthMiddleware` | API-key auth, below |
| 12 | `PasswordExpired` | Code 313 when the password expired, except a recovery allowlist (`core/middleware/password_expired.go`) |
| 13 | `CSRFTokenGuard` | Unsafe methods with a session cookie must send the CSRF header matching the server-side token (`core/middleware/csrf_protect.go`) |
| 14 | `CoreRBACMiddlewares` | xpack only; `nil` in community |
| 15 | `Proxy` | §1.1 |

Route groups then add `SessionAuth()` and `PasswordExpired()` per group (`core/router/ro_base.go`, `ro_setting.go`).

**Sessions (not JWT).** `golang-jwt` appears only as an indirect dependency in `core/go.mod`. Sessions are an in-memory map (`core/init/session/psession/psession.go`): a 32-byte random id cookie (HttpOnly, SameSite=Lax) plus a separate readable CSRF cookie whose value must come back in a header. Expiry slides by `SessionTimeout` (default 86400 s, `core/init/migration/migrations/init.go` L82) on every request (`RefreshIfNeeded` L158). At most 1024 sessions with oldest eviction (`maxSessionEntries` L41). Password or username change calls `DeleteByID` (`core/app/auth/auth.go:deleteCurrentSession`). Logout also revokes the user's terminal sessions (`core/app/service/auth.go:LogOut`). Every restart logs everyone out.

**Entrance.** `/{entrance}` serves `index.html` and sets cookie `SecurityEntrance=base64(entrance)`. `/` and frontend routes are served only with that cookie or a live session (`core/utils/security/security.go:CheckSecurity`, `CanServeFrontendPath`). API paths do not contain the entrance; login re-checks it from header `EntranceCode` or the cookie (`core/app/api/v2/auth.go:Login` L31). The response to unauthenticated visitors is configurable through `NoAuthSetting`: 200 decoy page, 400–500, or 444 which closes the socket (`LoadErrCode`, `HandleNotSecurity`).

**Login hardening.** `global.IPTracker` per IP: after one failure the next login needs a captcha; after 10 failures the IP is locked for 5 minutes; records expire after 30 minutes; at most 100 IPs are tracked (`core/init/auth/ip_tracker.go`). With MFA enabled, the password step returns an MFA session id valid for 5 minutes, bound to the client IP and entrance, with 5 attempts before a captcha is required (`core/init/auth/mfa_session.go`, `core/app/auth/auth.go:VerifyMFALogin` L130). Login logs are written asynchronously with IP and user agent.

**API keys** (`core/app/auth/api_auth.go:APIAuthMiddleware`): header `1Panel-Token` = HMAC-SHA256(key, `"1panel:"+timestamp`) (legacy: MD5(`"1panel"+key+timestamp`)), header `1Panel-Timestamp` within `ApiKeyValidityTime` minutes (default 120) with 60 s clock tolerance, mandatory IP allowlist (an empty list denies), and trusted-proxy aware client IP. v2 supports several keys with status, expiry, revision, a unique `RequestID` for idempotent creation, a key hint and an encrypted secret (`core/app/model/api_key.go`). Weak spots: token comparison is not constant-time, replay is possible inside the window, and the secret must be stored reversibly for HMAC.

**Operation log** (`core/middleware/operation.go:OperationLog` L39): skips `GET` and any path containing `search`; looks up the route's `@x-panel-log` entry; buffers the request body to extract the declared `bodyKeys`; optionally resolves ids to names with `BeforeFunctions` (table/column lookups); redacts credential settings (`redactCredentialSetting`); wraps the response writer; after the handler records user, auth method (session or API key id), IP, node, path, method, user agent, latency, and success/failure from the envelope `code`. Handlers can pass resolved values back in header `X-Op-Resolved`, which the middleware strips from the response (`agent/app/api/v2/helper/helper.go:SetOperationLogValues`).

### 1.5 Task system

`agent/app/task/task.go`:

- **Model** in `task.db` (`agent/app/model/task.go`): `id` (UUID; the client may supply it as `taskID` so the UI opens the log viewer before the call returns), `name` (localized), `type` (scope such as `App`, `Website`, `Cronjob`), `operate`, `resource_id`, `status`, `current_step`, `error_msg`, `log_file`, `end_at`.
- **Log**: `<TaskDir>/<scope>/<taskID>.log`, logrus with a timestamp-only formatter, ended by `[TASK-END]` (`NewTask`).
- **Sub-tasks**: `AddSubTask`, `AddSubTaskWithOps(name, action, rollback, retry, timeout)`, `AddSubTaskWithIgnoreErr`. `SubTask.Execute` retries; after the last failed attempt it runs that sub-task's rollback. `executeRegistered` then runs the rollbacks of the sub-tasks that already succeeded and sets `failed` or `canceled`.
- **Cancel**: each task registers a `context.CancelFunc` (`global.RegisterTaskCancel`); cron "stop" uses it (`agent/app/service/cronjob.go:HandleStop` L704).
- **Concurrency**: `CheckTaskIsExecuting(name)`, `CheckResourceTaskIsExecuting(op, scope, id)`, `CheckScopeTaskIsExecuting(scope, id)`, and `ExecuteQueued(slots chan)` for bounded parallelism.
- **Output streaming**: commands run through `cmd.NewCommandMgr(cmd.WithTask(t))`, whose writer appends stdout/stderr lines to the task log while the command runs (`agent/utils/cmd/cmdx.go:run` L311).
- **UI**: polling. `POST /logs/tasks/read` (`agent/app/api/v2/task.go:ReadTaskLogByLine` → `agent/app/service/task.go:ReadByLine`) returns a page of lines, the task status and an `end` flag; files over 512 MiB are tailed (`agent/utils/files/utils.go:MaxReadFileSize` L30, `TailFromEnd` L122). The frontend polls with `setInterval` (`frontend/src/components/log/file/index.vue` L247).
- **Restart recovery**: `TaskLogService.SyncForRestart` → `UpdateRunningTaskToFailed` (`agent/app/service/task.go`, called from `agent/init/business/business.go:syncTask`).

Two defects not to copy: a sub-task timeout returns `"timeout!"` but does not stop the action goroutine, which keeps running (`SubTask.Execute`); and earlier rollbacks run in registration order instead of last-in-first-out (`executeRegistered`).

### 1.6 Cron, migrations, configuration, startup, CLI

**Cron** (`agent/cron/cron.go:Run`): `robfig/cron/v3` in the host time zone with `Recover` and `DelayIfStillRunning`. Built-in jobs:

| Schedule | Job |
| --- | --- |
| every `MonitorInterval` s | metric sampler (`StartMonitor`, `agent/app/service/monitor.go` L707) |
| `@daily` | stop websites past their expiry date (`agent/cron/job/website.go`) |
| `0 */6 * * *` | SSL auto-renew (`agent/cron/job/ssl.go`) |
| random `m h * * *`, h in 0–2 | app-store sync and container image update check |
| `0 3 */31 * *` | OneDrive/AliDrive token refresh (`agent/cron/job/backup.go`) |
| `@every 240h` | unused description cleanup |

User jobs are loaded from `cronjobs`; a `Spec` can hold several expressions joined by `&&`, one cron entry each (`agent/app/service/cronjob.go:StartJob` L683). Records still `Running` at boot are marked failed.

**Database and migrations.** `agent/utils/common/sqlite.go:GetDBWithPath`: directory 0700, file and `-wal`/`-shm`/`-journal` 0600, `journal_mode=WAL`, `synchronous=NORMAL`, `busy_timeout=5000`, `temp_store=MEMORY`, 4 open connections. Migrations are ordered `gormigrate` lists with string ids such as `"20240722-init-setting"` (`agent/init/migration/migrate.go`, `agent/init/migration/migrations/init.go` L36+); `alert.db` runs migrations inside transactions (`UseTransaction = true`). Large indexes are built in the background after startup (`agent/init/hook/hook.go:ensureMonitorIndexes`).

**Settings and configuration.** Runtime configuration is a key/value `settings` table seeded by migrations. Install-time values (`BASE_DIR`, `ORIGINAL_PORT`, `ORIGINAL_USERNAME`, `ORIGINAL_PASSWORD`, `ORIGINAL_ENTRANCE`, `LANGUAGE`) are read from the `/usr/local/bin/1pctl` shell script (`core/init/viper/viper.go:Init`) and copied into settings by the first migration. Notable defaults: `SessionTimeout=86400`, `SSL=disable`, `ExpirationDays=0`, `ComplexityVerification=enable`, `NoAuthSetting=200`, `ApiKeyValidityTime=120`, `MonitorStoreDays=7`.

**Startup.** Core (`core/server/server.go:Start` L40): regex cache → config → log → DB → migrations → i18n → validator → GeoIP → cron → sessions → hooks → agent proxy → router → listener. Listener modes: HTTP, HTTPS, or "mux", where `cmux` serves TLS and answers plain HTTP with a 307 to HTTPS (`handleMuxHttpConn`). The TLS certificate is held in an atomic `constant.CertStore` and served through `GetCertificate`, so it can be replaced without restart (L115–L133). Server timeouts: read-header 5 s, read/write 600 s, idle 240 s. Agent (`agent/server/server.go:Start`): dirs → log → cleanup of interrupted downloads → DBs → migrations → i18n → cache → validator → cron → hooks → firewall init → router → listener; then `business.Init` runs background syncs for the app store, installed apps, runtimes, SSL, tasks, a default ACME account, and Docker Compose detection.

**CLI** (cobra, `core/cmd/server/cmd`, wrapped by the `1pctl` script). Every command requires root (`isRoot()`) and edits `core.db` directly:

- `user-info`; `update username|password|port`;
- `reset mfa|https|entrance|ips|domain|passkey` (`reset.go`);
- `listen-ip ipv4|ipv6`;
- `restore`: roll back the last upgrade from `tmp/upgrade/<version>/original`, including binaries, service files and the DB directory, then clean orphan `-wal`/`-shm` files (`restore.go`);
- `version`, `app init`.

### 1.7 What to copy in Rust/Axum, and what not

| Copy | Why |
| --- | --- |
| Task objects with per-task log file, steps with retry/timeout/rollback, client-supplied task id, restart recovery | Gives live logs, resumable UI and a uniform audit unit for every long operation |
| Process-group execution (`Setpgid` + kill the group) | Timeouts and cancels really stop `docker pull`, `apt`, `curl` children |
| Startup reconciliation of every "in progress" status | No resource stays stuck in `installing`/`applying` after a crash |
| Compare-and-set status updates in SQL | Prevents double apply/renew without global locks |
| Created-files journal with inode checks for multi-file changes | Rollback never deletes content it did not create |
| Validate before cutover, then atomic rename (TLS pair, ports) | Avoids a panel that cannot start |
| Maintenance lock (`SystemStatus`) during upgrade/restore | Stops writes while files and DB are swapped |
| Per-concern SQLite files (tasks, monitor, alerts) | High-write tables do not contend with the main DB; retention by deleting old rows is cheap |
| CLI reset commands for every lock-out feature | Recovery without SQL |
| Declarative audit metadata per route, latency and outcome recorded centrally | One audit implementation instead of ad-hoc `log_operation` calls |
| Trusted-proxy aware client IP and CIDR allowlists | Correct rate limiting and audit behind a reverse proxy |
| mTLS plus node-id pinning for remote agents | Sound node authentication when nodes arrive |

| Do not copy | Problem in 1Panel | Better in Rust |
| --- | --- | --- |
| Reversibly stored admin password (`core/app/auth/auth.go:CheckPassword` L206 decrypts with AES and compares) | DB plus key leak equals password leak | Keep Argon2id (`armilore/src/auth.rs:hash_password`) |
| AES-128-CBC without MAC, key in the same DB, short keys padded with `'u'` (`agent/utils/encrypt/encrypt.go:StringDecryptWithKey`) | Malleable ciphertext; DB backup leaks key and data together | XChaCha20-Poly1305 with a key file outside the DB |
| Backup encryption with `openssl enc -aes-256-cbc -salt` and no `-pbkdf2` (`agent/utils/files/tar_gz.go` L80) | Weak KDF, no integrity | `age` or an AEAD stream with an Argon2 KDF |
| In-memory sessions | Restart logs everyone out; 1024-session cap | Keep Armilore's hashed SQLite sessions; add idle timeout |
| Global per-request localizer (`agent/i18n/i18n.go:UseI18n` assigns `global.I18n`) | Data race; concurrent users can get each other's language | Locale in request extensions |
| HTTP 200 envelopes for errors | Harder for API/MCP clients and proxies | Real status codes plus a stable error code |
| No server-side validation of app form fields; form `rule`s are UI-only (`agent/app/service/app.go:InstallWithHooks` L374 merges `req.Params` into `.env`) | Arbitrary values reach compose files | Keep `armilore/src/app_actions.rs:prepare_action` |
| Root DB passwords in argv (`docker exec ... mysql -uroot -p<pw>`, `agent/utils/mysql/client/local.go:Backup` L285) | Visible in `ps` | Pass via env (`MYSQL_PWD`) or a 0600 option file |
| No checksum or signature on panel upgrades or app packages (`core/app/service/upgrade.go:Upgrade` L146, `agent/app/service/app_utils.go:downloadApp` L981) | TLS is the only integrity check | Signed index (minisign/ed25519) plus per-file SHA-256 |
| Remote shell script executed after upgrade (`core/app/service/logs.go:runRemoteShellScript`) | Supply-chain risk | Never pipe remote scripts to `sh` |
| Swallowed errors, for example `ChangeAppPort` returns `nil` on failure (`agent/app/service/app_install.go` L911) and `checkPort` accepts non-numeric strings (`agent/app/service/app_utils.go` L60) | Silent misconfiguration | `Result` everywhere |

---

## 2. Feature inventory

Routes were enumerated from `agent/router/ro_*.go`, `agent/router/backup.go` and `core/router/*.go`.

| Module | User-facing features | Main sources |
| --- | --- | --- |
| App store | Remote catalog sync (version marker + zipped index), local and custom apps, tags, search, recommendations; per-version detail with form fields; install with params, advanced container options (CPU/memory limits, container name, edit compose, GPU); installed list with status, ports, web UI link, favorites, sort; start/stop/restart/rebuild/sync/reload; params edit with restart; port change; upgrade with backup and image pre-pull; ignore an upgrade; uninstall with options (delete backups, DB, images, force); dependency check before delete; connection info for DB apps | `agent/router/ro_app.go`; `agent/app/service/app.go`, `app_install.go`, `app_upgrade.go`, `app_utils.go`, `app_sync_task.go` |
| Websites (OpenResty) | Types: static, PHP runtime (container or local FPM), reverse proxy, deployment (bind or install an app), Node/Java/Go/Python/.NET runtime, subsite, TCP/UDP stream; domains with ports and IDN; HTTPS with HTTP/2, HTTP/3, HSTS, redirect; rewrite presets (35 built-in in `agent/cmd/server/nginx_conf/rewrite/`) and custom; multiple proxies with cache, browser cache, sub_filter, CORS, SNI, upstream TLS verify; load balancers (upstreams); redirects (301/302, domain/path/404); basic auth (site and per path); anti-leech; CORS; real IP; default site; stop/start (stop page); expiry date; access/error logs view, clear, toggle; site dir and permissions; PHP version switch (batch); composer; templates; raw config edit; batch operations; group | `agent/router/ro_website.go`; `agent/app/service/website*.go`, `nginx*.go` |
| SSL / ACME / CA | ACME accounts (Let's Encrypt, ZeroSSL with EAB, Google, Buypass, FreeSSL, custom directory URL; key types; proxy; `agent/utils/ssl/acme.go:getCaDirURL`); DNS accounts for 29 providers (`agent/utils/ssl/dns_provider.go` L45–L73); HTTP-01 webroot, DNS-01, manual DNS; IP certificates (short-lived profile); upload paste or local files; auto-renew; push files to directories; post-issue shell hook; download; self-signed CA (create, import, issue, renew); push to nodes | `agent/router/ro_website_ssl.go`, `ro_website_acme_account.go`, `ro_website_dns_account.go`, `ro_website_ca.go`; `agent/app/service/website_ssl.go`, `website_ca.go`; `agent/utils/ssl/*` |
| Runtimes | PHP (app-store images; extensions install/uninstall; php.ini, FPM config and status; container settings; supervisor processes inside), Node (package scripts, modules), Java, Go, Python, .NET (code dir mounted, exposed port); start/stop/restart; sync status at boot | `agent/router/ro_runtime.go`; `agent/app/service/runtime*.go`, `php_extensions.go` |
| Databases | Local DB apps and remote servers (MySQL/MariaDB, PostgreSQL, Redis, MongoDB); connection check before saving remote ones; databases (create, charset/collation, delete check); users and grants (MySQL, PG); password change; remote access toggle; variables, status, my.cnf; Redis conf, persistence, password, CLI; import existing DBs from server; backup/restore per DB | `agent/router/ro_database.go`; `agent/app/service/database*.go`; `agent/utils/mysql`, `postgresql`, `redis` |
| Containers | Containers (create/update/upgrade, operate, rename, commit, logs, stats, resource limits, files inside containers, prune); image update checks with schedule; Compose projects (create, env, test, operate, update, pin, logs); compose templates; images (pull/push/build/save/load/tag/remove, remote search); networks; volumes; registries; daemon.json, log options, IPv6, Docker start/stop | `agent/router/ro_container.go`; `agent/app/service/container*.go`, `image*.go`, `docker.go` |
| Files | Browse with search; tree; create; delete (recycle bin); batch delete; chmod/chown (recursive, batch); compress/decompress with stop; read, preview, save; edit history with restore; remarks (xattr); upload (multipart, chunked, resumable); download (also chunked); wget with progress and stop; move/copy with stop; size and per-depth size; share links with QR and public download; favorites; mounts; users/groups; format conversion; AI search | `agent/router/ro_file.go`; `agent/app/api/v2/file.go`; `agent/app/service/file*.go`, `recycle_bin.go`; `agent/utils/files/*` |
| Terminal / SSH | Local terminal (SSH to localhost with stored credentials), SSH hosts with groups and connection test, container exec terminals (also DB/Redis CLIs); session list, close, reattach; SSH server config (port, root login, password auth, listen address), sshd file edit, SSH certificates, SSH login log with export | `agent/router/ro_host.go`; `agent/app/api/v2/terminal.go`; `agent/utils/terminal/*`; `agent/app/service/ssh.go` |
| Cron jobs | Types: shell (bash/python/sh, user, in container, script library), curl URLs, website/app/database/directory/system-log backup, snapshot, website log cut, junk clean, NTP sync, IP group sync, log cleanup; specs (multiple), retries, timeout, ignore error, retention copies, multiple backup targets, encryption secret, exclusion rules; run once, stop, enable/disable, groups, import/export; records with logs, clean | `agent/router/ro_cronjob.go`; `agent/app/service/cronjob*.go` |
| Backup accounts and records | Local, S3, MinIO, OSS, COS, Kodo, UPYUN, SFTP, WebDAV, OneDrive, AliDrive, Google Drive; connection check; buckets; token refresh; backup/recover for apps, websites, DBs, runtimes, containers, compose; recover from upload; records with size, description, download, delete | `agent/router/backup.go`; `agent/app/service/backup*.go`; `agent/utils/cloud_storage/*` |
| Firewall | Backends firewalld, ufw, iptables, nftables with lifecycle (start/stop/restart); base status and ping ban; port rules; IP rules; rules browse/update/delete/reorder with backups and reset; native detail; port whitelist for panel and SSH; IPv6 settings; port forwarding (DNAT) with sysctl; Docker published-port guard and policies | `agent/router/ro_host.go` (`/firewall/*`); `agent/app/service/firewall*.go`, `forward.go`; `agent/utils/firewall/*` |
| Monitoring / dashboard / alerts | Dashboard (OS, current load, top CPU/mem processes, quick jumps, app launcher, quick directories); host monitor with base, IO per device, network per NIC; interval, retention, clean; GPU/NPU/XPU monitoring; alerts (CPU, memory, load, disk, SSL expiry, website expiry, cron failure, ClamAV, login, panel update…) delivered by email, SMS, WeCom, DingTalk, Feishu, Bark or webhook (method constants in `agent/constant/alert.go`; some methods are xpack-only); alert logs | `agent/router/ro_dashboard.go`, `ro_host.go` (`/monitor/*`), `ro_alert.go`; `agent/app/service/monitor.go`, `dashboard.go`, `alert*.go` |
| Logs | Login log (with GeoIP), operation log, clean; system logs (journald services and files); task log list and viewer; website and SSH logs | `core/router/ro_log.go`; `agent/router/ro_log.go`; `core/app/service/logs.go`; `agent/app/service/logs.go` |
| Settings / security | Panel name, language, theme, menu; port, bind address, IPv6, bind domain, allowed IPs, trusted proxies; entrance and unauthenticated response; HTTPS (self-signed via CA, paste, local file, select an issued cert) with download; session timeout; password complexity and expiry; MFA (TOTP), passkeys (WebAuthn, needs bind domain + HTTPS); API keys; system proxy; app store config; terminal settings; file download preferences; memo; upgrade with release notes and rollback | `core/router/ro_setting.go`, `ro_base.go`; `core/app/service/setting.go`, `auth.go`, `api_key.go`, `upgrade.go` |
| Toolbox | Device: DNS, hosts file, hostname, system user password, swap, time zone, NTP; junk scan and clean; supervisor (status, init, config, processes); fail2ban (status, config, banned IPs, sshd jail); FTP (Pure-FTPd users, logs, sync); ClamAV scans with schedules and records | `agent/router/ro_toolbox.go`, `ro_host.go` (`/tool/*`); `agent/app/service/device*.go`, `host_tool.go`, `fail2ban.go`, `ftp.go`, `clam.go` |
| Snapshots | Full-panel snapshot (panel data, DBs, app data, images, backups, task logs) with rules and ignores; upload to backup accounts; import; recover with pre-recover backup; rollback | `agent/router/ro_setting.go` (`/snapshot/*`); `agent/app/service/snapshot*.go` |
| Processes and disks | Process list over websocket, stop, listening ports, per-PID info; disks: partition, mount, unmount | `agent/router/ro_process.go`, `ro_host.go` (`/disks/*`); `agent/app/service/process.go`, `disk*.go` |
| Nodes / cluster | Community: local node only. xpack: node management, proxying, SSL push, app push, master-driven upgrades, cluster DB replicas | `core/utils/xpack/helper/multi_node_helper.go`; `agent/server/server.go` (remote mTLS mode) |
| AI / MCP | Ollama models, vLLM, GPU groups and usage, model accounts and providers; AI agents (OpenClaw, Hermes) with channels (Feishu, Telegram, Discord, WeCom, DingTalk, Weixin, QQ), plugins, skills; MCP servers run as `supergateway` containers (npx/uvx images) exposing SSE or Streamable HTTP, bindable to a website (`agent/app/service/mcp_server.go` L38–L39); core MCP gateway with credentials, per-tool grants, invocation audit; AI terminal assistant | `agent/router/ro_ai.go`; `core/router/ro_mcp.go`; `core/app/model/mcp.go`; `core/app/service/mcp*.go` |
| VMs | KVM environment, VMs, templates, disks, snapshots, ISO library, networks/bridges, storage pools, console over websocket | `agent/router/ro_vm.go`; `agent/app/service/vm*.go` |
| Misc | Script library (core), command library, groups, favorites, quick directories, diagnostics (goroutines, pprof) | `core/router/ro_script_library.go`, `command.go`, `ro_runtime_diagnostics.go` |

---

## 3. Key logic deep dives

### a) App store

**Catalog format (1Panel).** `apps/<key>/data.yml` holds app metadata under `additionalProperties` (`key`, `tags`, `type`, `crossVersionUpdate`, `limit`, `recommend`, links, `architectures`). `apps/<key>/<version>/data.yml` holds `formFields` (`envKey`, `type`, `default`, `required`, `rule`, `edit`, `values`), and the version directory contains `docker-compose.yml` using `${CONTAINER_NAME}` and env keys, plus optional `scripts/{init,upgrade,uninstall,start,stop,restart}.sh`. In the fork, `init.sh` appears 96 times and `upgrade.sh` 29 times. Form `rule`s (`paramPort` 480×, `paramCommon` 181×, `paramComplexity` 63×) are frontend validator names only.

**Data model** (`agent/app/model/app.go`, `app_detail.go`, `app_install.go`, `app_install_resource.go`):

- `App`: key, type, status (`TakeDown` for removed apps), `limit` (max installs), `crossVersionUpdate`, `architectures`, `requiredPanelVersion`, `resource` (remote/local/custom), `lastModified`.
- `AppDetail`: version, params JSON (form), cached compose, `lastModified`, download URL, `update` flag.
- `AppInstall`: unique name, app/detail ids, version, `env` (JSON of params), `param` (credentials summary), compose text, status, message, container names (comma list), service name, HTTP/HTTPS ports, web UI, favorite, sort order.
- `AppInstallResource`: links between installs and databases (`app_install_id`, `link_id`, `resource_id`, `key`, `from`).

**Catalog sync** (`agent/app/service/app.go:SyncAppListFromRemote` L1033):

1. Single flight: an in-process flag `appStoreSyncing` behind a mutex; a second call returns immediately.
2. A task with two sub-tasks. `GetAppUpdate` (L908) fetches `<repo>/<mode>/1panel.json.version.txt` and compares it with setting `AppStoreLastModified`; status `Syncing` short-circuits. If the remote index requires a newer panel (`list.Extra.Version`), it fails with `ErrVersionTooLow`.
3. Download and unzip `1panel.json.zip` (`getAppList` L976); sync tags; delete unused custom apps.
4. `getApps` merges remote definitions over existing rows. `processOneApp` (`app_sync_task.go` L154) drops versions whose `SupportVersion` exceeds the panel version, and clears the cached compose when a version's `lastModified`, params or download URL changed.
5. `classifyAndPersistAppsWithStats` (L268) in one transaction: add new apps, update existing ones, delete taken-down apps only when nothing is installed from them (otherwise keep them as `TakeDown`).
6. On failure: reset `AppStoreLastModified` to `0` and status to `Error` so the next run retries fully. Panics are recovered and also set `Error`.

Per-version packages are downloaded lazily at install time (`app_utils.go:downloadApp` L981) as `<key>-<version>.tar.gz`, extracted into the resource dir and marked with `.1panel-appstore-version`. `appDetailRepo.MarkDownloaded` (`agent/app/repo/app_detail.go` L69) clears the `update` flag only if `last_modified`, `params` and `download_url` still match, which catches a catalog sync that happened during the download. There is no checksum or signature check.

**Install** (`agent/app/service/app.go:InstallWithHooks` L374):

1. Ensure the Docker network `1panel-network`; reject duplicate names case-insensitively.
2. DB apps: the name must not clash with remote DBs. If `PANEL_DB_HOST` names a local DB app, that app must be running (`ErrAppIsDown`).
3. Port check for every `PANEL_APP_PORT*` param (`checkPort` L60): not used by another install (`ErrPortInOtherApp`), not listening on the host (`common.ScanPort`, `ErrPortInUsed`).
4. Install limit (`checkLimit` L919).
5. Compose: parse YAML (or the user-edited compose); generate container name `1Panel-<key>-<rand4>` or validate a custom one against installs and running containers with a different compose workdir (`checkContainerNameIsExist` L1155); rename the single service to the install name; add resource limits and port publishing (`AddDockerComposeCommonParam` L1875).
6. Insert `AppInstall` with status `Installing`, then create the task.
7. `createLink` (L216) adds sub-tasks with rollback: register a DB app in `databases`, or create the app's database and user on the chosen DB server and record an `AppInstallResource`; the rollback deletes those links.
8. Main sub-task (1 h timeout): `copyData` (L1053) copies the version dir to `<install_dir>/<key>/<name>`, merges params into `.env`, writes the compose file; run `scripts/init.sh` (`runScript` L1114, 10 min timeout); for OpenResty prepare site dirs and default config; `upApp` (L1181) pulls images with progress (falls back to a local image if the pull fails and it exists), `docker compose up`, sets `Running` or `UpErr`.
9. On failure, status `InstallErr` with the task error; an image pull timeout gets a friendlier message.

**Status sync** (`app_install.go:syncAppInstallStatus` L1155, `app_utils.go:synAppInstall` L1535): skip while an operation is pending; first reconcile a pending status against the latest task (`app_operation_status.go:reconcileAppInstallTaskFailure` L40). That function only marks failure if the task finished after the install row was last updated, and updates with `WHERE id=? AND status=? AND updated_at=?` as a compare-and-set. Then list the install's containers and map the counts: all exited → `Stopped`; all running → `Running`; all restarting → `Restarting`; all paused → `Paused`; none found → `Error` "container not found"; mixed → `UnHealthy` with the names. At agent boot, `SyncAll(true)` (L707) turns interrupted pending states into `InstallErr`/`UpgradeErr`/`Error` "interrupted" and starts installs left in `WaitingRestart`.

**Upgrade** (`agent/app/service/app_upgrade.go`), a phase machine:

- Guards: status not `Upgrading`; per-install lock in `appUpgradeLocks sync.Map`; no task of scope App running for this install; target version differs (`upgradeInstall` L92).
- `prepare` (L205), without touching the live install: download the target package; stage it in a temp dir next to the install; copy the current `.env` (and app-specific state such as OpenResty modules); render the new compose and `.env` (`renderUpgradeEnv` L853 keeps existing values, app-specific overrides); write both atomically into the stage (`writeUpgradeFile` L924: temp file, chmod, write, fsync, rename); parse the compose project and require an image or build for every service; pre-pull or build images and verify they exist locally (`prepareUpgradeImagesWithClient` L801).
- `cutover` (L419): `docker compose stop` (phase `Stopped`); snapshot `.env`, `docker-compose.yml`, `scripts` (and app-specific files) into a temp dir (`createUpgradeFileSnapshot` L974); optional backup of the whole install through the normal backup path, rejecting empty or failed archives and keeping the latest 3 `upgrade_backup` records (`backup` L558); `compose down`; apply staged files while recording every created path (`applyStagedFiles` L586); write `.env`; run `scripts/upgrade.sh`; write compose; `compose up` without build; discover the new container names; save the candidate row; sync status; delete old images if asked.
- `rollback` (L613) depends on the phase reached: not yet down → `compose start`; down but not mutated → `compose up` with the old files; mutated → `compose down`, restore the file snapshot, remove created paths in reverse order (`restoreManagedFiles` L738), recover from the backup if one exists, `compose up`. Then save the original row. If rollback fails, the install is marked `UpgradeErr` with both errors.
- `cleanup` (L771) removes the stage and snapshot unless a failed rollback needs them for manual recovery.

**Uninstall** (`app_utils.go:deleteAppInstall` L342): set `Uninstalling`; run `scripts/uninstall.sh` or `compose down` then `uninstall.sh`; if the script fails and the delete is not forced, bring the app back up; optionally delete images; in one transaction delete the install, linked resources (optionally drop the DBs), DB rows, MySQL/PG user metadata and backup records; delete the install dir, the parent dir if empty, and optionally local backups. Before that, `DeleteCheck` (`app_install.go` L939) lists websites deployed from the app and other apps linked to it, so the UI can block or warn.

**Params edit** (`app_install.go:UpdateWithBeforeRestart` L483): re-check changed ports; optionally re-render compose with advanced options or a user compose; validate a changed container name; write the merged `.env` and compose; `restoreConfig` restores both files and sets `UpErr` if the rebuild or lifecycle restart fails; if the app's proxy target changed, rewrite the bound website's root proxy and `nginx -t`/reload with restore on failure. `GetParams` (L998) returns current values with form metadata (`rule`, `required`, `edit`).

**Operations** (`app_install.go:Operate` L274): start/stop/restart call compose synchronously, or run as tasks when lifecycle scripts are used (`operateAppTask` L369); rebuild, sync, upgrade, delete, reload (OpenResty) and favorite.

**Mapping to Armilore** (`armilore/src/handlers/apps.rs:run_task` L170, `execute_action` L304; `armilore/src/store.rs`): Armilore's model is "the package's `run.sh <action>` does the work", which is close to 1Panel's lifecycle-script mode. What Armilore lacks is the state machine around it: pending states, reconcile, staging and rollback, dependency and port checks, compatibility gating and a catalog update path.

### b) Websites on OpenResty

**Layout** (`agent/app/service/website_utils.go:GetSitePath` L1755, `GetOpenrestyDir`). Root = setting `WEBSITE_DIR`, default `<data>/www`; inside the container it is `/www`.

- `conf.d/<alias>.conf` for HTTP sites, `stream.d/<alias>.conf` for streams; `default/` holds the default server and rewrite presets.
- `sites/<alias>/`: `index/` (document root), `log/access.log`, `log/error.log`, `ssl/fullchain.pem`, `ssl/privkey.pem` (0600), `proxy/*.conf` (one file per proxy; disabled ones renamed `.bak`), `rewrite/<alias>.conf`, `redirect/`, `auth_basic/auth.pass`, `path_auth/`, `upstream/`, `cors/cors.conf`, `cache/`, `php-pool/php-fpm.sock`.
- Template `agent/cmd/server/nginx_conf/website_default.conf`: denies dotfiles and `.user.ini|.htaccess|.git|.env|.svn|…`, has `location ^~ /.well-known/acme-challenge { root /usr/share/nginx/html; }` for HTTP-01, and rejects script extensions under `.well-known`.

**Data model** (`agent/app/model/website.go`, `website_domain.go`): `Website` has protocol, primary domain, type, alias, status, HTTP config, expiry date, proxy/proxy type, site dir, log flags, default server, IPv6, rewrite name, and foreign keys to group, SSL, runtime, app install, FTP, parent site, DB. `WebsiteDomain` rows are (domain, port, ssl).

**Create** (`agent/app/service/website.go:CreateWebsite` L314):

1. Global `websiteListenMutation` lock. Alias `default` is reserved; Chinese aliases become punycode; aliases must be unique.
2. Domains (`getWebsiteDomains` L1443): `IsValidNginxServerName` or IP, punycode, lower-case, default port = OpenResty HTTP port, (domain, port) must not be used by another site (`ErrDomainIsUsed`). New ports must not belong to an app or runtime or be listening (`checkWebsitePort` L1504). `checkWebsiteListenConflict` covers HTTPS/listen interactions.
3. HTTPS at creation requires an SSL record with PEM and key.
4. Type-specific preparation: deployment (install a new app or bind an existing one, proxy = the app's port), runtime (PHP via TCP or unix socket FPM, other runtimes via `127.0.0.1:<port>`), subsite (inherits the parent's root/runtime), stream (upstream servers and algorithm).
5. A task with sub-tasks: create DB (optional); "configure OpenResty" with rollback; FTP user and firewall port opening as ignore-error sub-tasks.
6. Configure (`configDefaultNginx` L477): create folders and default files through the `websiteCreateFiles` journal; parse the template into the nginx AST; set `listen` per domain port (+IPv6), `server_name`, logs, then root/proxy/PHP per type; write TLS files if requested; create the WAF config; then `nginx -t` and reload inside the container (`opNginx` L333 runs `docker exec <container> nginx -t|-s reload` with a 20 s timeout); only then insert the website and domains in one DB transaction.
7. Rollback: `createdFiles.rollback()` then reload.

**The created-files journal** (`websiteCreateFiles`, L133–L320): records every directory and file this attempt created together with its `os.FileInfo`. Generated configuration is created with `O_EXCL` and fails on collision; user content and logs use "preserve existing". Rollback walks the entries in reverse and removes an entry only if `os.SameFile` still matches the recorded inode; `os.Remove` refuses non-empty directories, so untracked content survives. `chownNew` only chowns paths this attempt created.

**Edits.** Most features parse the site config with 1Panel's own nginx parser (`agent/utils/nginx/parser`), mutate the AST (`components.Server`, `Location`, `Directive`), write it (`nginx.WriteConfig`) and call `nginxCheckAndReload(oldContent, path, container)` (`agent/app/service/nginx_utils.go` L341), which writes the old content back if `nginx -t` or the reload fails. Users can also edit the raw file. Examples:

- Proxies: `OperateProxy` (`website_proxy.go` L90) checks names and resolved paths stay inside the proxy dir without symlinks (`websiteProxyPathAllowed` L33, `websiteProxyResolvePath` L68); create fails if the file exists; a deferred function deletes the new file or restores the old one on error; features: match modifier/path, Host header, cache zone, browser cache (positive, zero = upstream, negative = no-cache), `sub_filter`, CORS with preflight, SNI and `proxy_ssl_verify`.
- Rewrite: writes `rewrite/<alias>.conf`, adds the include, restores the previous file if `nginx -t` fails (`website_rewrite.go:UpdateRewriteConfig` L21).
- Basic auth: bcrypt lines in `auth.pass`, `auth_basic` + `auth_basic_user_file` directives; directives removed when the file becomes empty (`website_auth_basic.go:UpdateAuthBasic` L63).
- Default site: removes `default_server` from the previous default and adds it to the new one, toggles the default server file (`website.go:ChangeDefaultServer` L1359). This is several file edits without an overall transaction.
- Stop/start: inject or remove a stop page in every server block instead of deleting routes; starting also resets an expired expiry date (`website_utils.go:opWebsite` L1252). The daily cron stops expired sites (`agent/cron/job/website.go`).
- Anti-leech `UpdateAntiLeech` (L1669), redirects `OperateRedirect` (L1873), CORS, real IP, HSTS (`ChangeHSTSConfig`), allowed IPs (`ConfigAllowIPs`).
- Logs: view by line, clear, toggle (`GetWebsiteLog` L1268, `OpWebsiteLog` L1300); rotation through the `cutWebsiteLog` cron type (`cronjob_helper.go:handleCutWebsiteLog` L351).

**Delete** (`website.go:DeleteWebsite` L812): refuses if subsites exist; optionally drops the site's DB (respecting "in use" checks); `delNginxConfig` (`website_utils.go` L775) deletes the config **and the whole `sites/<alias>` directory, document root included**, then reloads (errors ignored when forced); optionally uninstalls the linked app; deletes rows in a transaction; backup records are removed in the background.

**Mapping to Armilore** (`armilore/src/handlers/websites.rs`, `armilore/src/site_config.rs`): Armilore renders the whole file from the DB spec, names files by numeric id (`config_file_name` L31), writes atomically with fsync (`write_atomic` L513), snapshots the previous config and enabled link, and restores both if `nginx -t` or reload fails (`attempt_apply` L601, `rollback_site` L583). For the single managed file this is safer than 1Panel. Gaps appear when features add more files (TLS PEMs, auth files, includes): then the journal pattern is needed. Armilore also has no listen/port model (only `listen 80`, no IPv6 `listen [::]:80`), no extra domains, no IDN, no port-conflict checks against apps, no log rotation, and no ACME challenge location in the Rust renderer, even though `armilore-appstore/apps/nginx/templates/site.conf.tmpl` already has one.

### c) SSL

**Data model**: `WebsiteSSL` (`agent/app/model/website_ssl.go`): primary domain, other domains (comma list), PEM, private key, cert URL, issuer type/organization, provider (`dnsAccount`, `http`, `dnsManual`, `manual`, `selfSigned`), DNS/ACME/CA ids, auto-renew, start/expiry dates, status (`applying`, `ready`, error), message, key type, push-to-dir and dirs, skip DNS check, nameservers, disable CNAME, exec shell and script, is-IP flag. `WebsiteAcmeAccount`: email, directory URL, account key, type, EAB kid/HMAC, key type, use proxy, custom CA URL. `WebsiteDnsAccount`: name, type, authorization JSON. `WebsiteCA`: certificate (field named `CSR`), private key, key type.

**Accounts.** On first boot a default Let's Encrypt account is created (`agent/init/business/business.go:initAcmeAccount`). Registration supports ZeroSSL EAB lookup and custom directory URLs (`agent/utils/ssl/acme.go:NewRegisterClientWithContext`, `getCaDirURL`, `getZeroSSLEabCredentials`).

**Obtain/renew** (`agent/app/service/website_ssl.go:obtainSSL` L436):

1. Refuse if status is already `applying` (`InExecuting`). HTTP-01 requires an installed OpenResty and rejects wildcard domains; its webroot is `<openresty>/root`, which is the `/usr/share/nginx/html` that every site maps `/.well-known/acme-challenge` to.
2. Compare-and-set `status = applying` with `WHERE id=? AND status <> 'applying'` (`agent/app/repo/website_ssl.go:TryMarkApplying` L99).
3. A per-certificate log file (`<SSLLogDir>/<domain>-ssl-<id>.log`); auto-renew appends with a header.
4. In a goroutine with a timeout: lego client; DNS-01 via a provider config built from the account JSON, optional recursive nameservers, optional skip of the authoritative propagation check, CNAME following controllable through a process-wide env var under a mutex (`agent/utils/ssl/client.go:UseDns` L82, `lockDNSChallenge` L224); HTTP-01 via lego's webroot provider (`UseHTTP` L114); retry on ACME 503 (`ObtainSSL` L128); IP certificates through a CSR with the `shortlived` profile (`ObtainIPSSL` L167); manual DNS through a custom client that exposes TXT records to the UI (`agent/utils/ssl/manual_client.go:RequestCertificate` L337).
5. Parse the issued certificate for start/expiry, issuer and organization; status `ready`; save files to configured directories; run the optional post-issue shell script; save.
6. Deploy: rewrite `ssl/fullchain.pem` and `privkey.pem` for every website using this certificate, then reload OpenResty once; if this certificate is the panel's, rewrite `secret/server.crt|key` and ask core to reload its TLS store (`reloadSystemSSL` L355); push to nodes if configured.

**Renew schedule** (`agent/cron/job/ssl.go`): every 6 hours, for certificates with auto-renew whose provider is not `manual` or `dnsManual` and whose status is not `applying`: renew when fewer than 720 hours (30 days) remain, or 72 hours for IP certificates. Self-signed certificates are re-issued by their CA for 10 years. Before the loop, `SyncSystemSSL` (L388) repairs a panel certificate on disk that diverged from the DB after an earlier failure. At boot `SyncForRestart` clears stuck `applying` states (`website_ssl.go` L1080).

**Upload** (`website_ssl.go:Upload` L878): paste or local paths; PEM-decode the key; walk the PEM chain to the first certificate with DNS or IP SANs; `tls.X509KeyPair` must succeed (certificate and key match); take expiry, start, issuer and organization from the certificate; primary domain and SAN list (DNS then IP) from the certificate itself; when updating an existing record, rewrite the files of all sites using it (`UpdateSSLConfig`).

**Self-signed CA** (`website_ca.go:Create` L72, `ObtainSSL` L174): create or import a root (validated by `parseAndValidateRootCA`), issue leaf certificates with chosen key type, validity (years/days), DNS and IP SANs, `localhost` allowed; renewable from cron. The panel's "self-signed" HTTPS option issues from the CA named `1Panel` (`core/app/service/setting.go:UpdateSSL` L450).

**Mapping to Armilore**: today Armilore stores certificates as records only, with a fabricated expiry for uploads (§6). Rust building blocks: `instant-acme` for ACME, `x509-parser` for parsing, `rcgen` (already used) for CA/leaf issuance, `rustls-pemfile` plus `rustls::crypto::ring::sign::any_supported_type` to prove a key matches a certificate.

### d) Cron jobs

**Data model** (`agent/app/model/cronjob.go`): `Cronjob` has name, type, group, spec (custom flag), executor, command, container, script mode (input/select/library) and script, user, script id, website/app/DB targets, URL items JSON, directory, snapshot rule, exclusion rules, source account ids, download account id, retry times, timeout, ignore error, retain copies, args, `is_executing`, status, entry ids, secret, config. `JobRecords`: cronjob id, task id, start time, interval, records/file paths, from-local flag, status, message. `ScriptLibrary` holds reusable scripts.

**Scheduling.** `StartJob` adds one robfig entry per `&&`-separated spec and stores entry ids for later removal (`cronjob.go:StartJob` L683, `AddCronJob` L899). `LoadNextHandle` previews the next run times (L507). Run once: `HandleOnce` (L601). Stop: cancels the record's task context (`HandleStop` L704).

**Execution** (`cronjob_helper.go:HandleJob` L33): if `is_executing` is set, write a failed "in executing" record and return; otherwise start a record and a task (scope `Cronjob`) and build sub-tasks by type (`loadTask` L94):

| Type | Behavior |
| --- | --- |
| `shell` | Script from input (written to `<data>/task/shell/<name>/<name>.sh` or `.py`), file path, or library; optional `sudo -u <user>`; optional `docker exec` into a container (copying a selected script in first); retries and timeout per job (`handleShell` L145) |
| `curl` | Each URL validated for CR/LF/NUL, optional user agent, invoked as `curl [--user-agent X] -- <url>` so a URL cannot become an option (`handleCurl` L199, `validateCronjobURLs` L933, `cronjobCurlArgs` L976) |
| `website`, `app`, `database`, `directory`, `log` | Backups to the selected accounts (`cronjob_backup.go:handleWebsite` L85, `handleApp` L27, `handleDatabase` L144, `handleDirectory` L242, `handleSystemLog` L292) |
| `snapshot` | Full snapshot (`handleSnapshot` L328) |
| `cutWebsiteLog` | Rotate site logs into backup files (`handleCutWebsiteLog` L351) |
| `clean` | System junk clean |
| `ntp` | Set system time from the NTP server |
| `syncIpGroup`, `cleanLog` | IP group sync, log cleanup |

**Retention.** `removeExpiredBackup` (L426) keeps the newest `RetainCopies` backup records per (cronjob, type, name, detail) and deletes older files from every account. `removeExpiredLog` (L472) keeps the newest `RetainCopies` records for non-backup jobs and deletes their record files, task rows and task logs.

**Notifications.** `handleCronJobAlert` (L515) pushes success or failure alerts through `alert_push`; canceled runs and all-skipped runs send nothing (`cronJobAlertResult`). Records still waiting at boot are marked failed "interrupted" and alerted (`agent/init/hook/hook.go:handleCronjobStatus`).

**Mapping to Armilore** (`armilore/src/jobs.rs`): Armilore's own cron parser with an idempotent `(schedule_id, minute)` primary key (`launch` L160) is a better duplicate-run guard than 1Panel's `is_executing` flag, which can stay `true` if the process dies (1Panel resets it at boot). Armilore lacks job types, retries/timeouts, per-run logs, notifications and time zone choice (UTC only).

### e) Backups

**Accounts** (`agent/app/model/backup.go`): name, type, public flag, bucket, access key, credential (both AES-encrypted at rest, decrypted in `newClientWithContext`, `backup.go` L581), backup path, vars JSON (endpoint, region, tokens). Providers implement one interface: `ListBuckets`, `ListObjects`, `Exist`, `Delete`, `Upload(ctx, src, dst)`, `Download`, `Size` (`agent/utils/cloud_storage/cloud_storage_client.go`), with clients for local, S3, MinIO, OSS, COS, Kodo, UPYUN, SFTP, WebDAV, OneDrive, AliDrive and Google Drive. `CheckConn` (L136) tests credentials before saving; OAuth tokens are refreshed by cron.

**Records** (`BackupRecord`): from (manual/cronjob), cronjob id, source account ids, download account id, type, name, detail name, file dir, file name, task id, status, message, description, args.

**What can be backed up**: apps (data dir + compose + `.env` + linked DBs, `backup_app.go:doAppBackup` L434), websites (site JSON + nginx config + `sites/<alias>` + app/runtime/DB depending on type, `backup_website.go:doWebsiteBackup` L249), MySQL/MariaDB (`mysqldump | gzip`), PostgreSQL, Redis (RDB/AOF), MongoDB, runtimes, containers, compose projects, directories, system logs, full snapshots.

**Upload semantics** (`backup.go:uploadWithMapWithContext` L475): upload to each selected account with retries; a failure on the **download account** (the primary copy used for restore) aborts and, for cron, deletes partial artifacts everywhere (`cleanupCronjobBackupArtifacts` L523); failures on secondary accounts are logged and skipped. `markBackupFailed` (L537) removes the local and remote files of a failed record.

**Encryption**: optional `secret` per backup: `tar | gzip | openssl enc -aes-256-cbc -salt -pass env:BACKUP_SECRET` (`agent/utils/files/tar_gz.go` L80). The secret travels in the environment, not argv. The cipher setup is weak (no PBKDF2, no MAC).

**Restore** (website example, `backup_website.go:handleWebsiteRecover` L75):

1. Take a rollback backup of the current site first (unless this is itself a rollback).
2. Extract (decrypting with the secret); read `website.json`; `checkValidOfWebsite` (L320) requires the same alias and type, and for deployments the same app.
3. Require the expected parts (`.conf`, `.web.tar.gz`, `.app.tar.gz`).
4. Restore the config, then the app/runtime/DB by type, then the site files; reload; save the website row with the original id.
5. On failure, restore the rollback backup.

Apps follow the same pattern and can re-create the DB and user from the backed-up env (`backup_app.go:handleAppRecover` L201, `reCreateDB` L472). MySQL restore streams the (gunzipped) dump into `docker exec -i ... mysql` (`agent/utils/mysql/client/local.go:Recover` L318).

**Retention**: per cron job (`removeExpiredBackup`); upgrade backups keep the last 3 (`app_upgrade.go:backup` L558).

**Mapping to Armilore** (`armilore/src/jobs.rs:snapshot` L102, `verify` L85): Armilore's panel-DB snapshot is well built (VACUUM INTO, sessions removed from the copy, `integrity_check`, SHA-256, hard-link publish, 0600). It lacks restore, other sources, remote targets, encryption and per-run logs.

### f) Files

- **Listing** (`agent/app/service/file.go:GetFileListWithContext` L125) is bounded by a concurrency slot (`acquireFileListSlot`); options are name search (recursive with `containSub`), hidden files, sort field and order, and pagination (`agent/utils/files` `FileOption`). Directory sizes are separate calls (`DirSize`, `DepthDirSize`).
- **Upload**: multipart, or chunked and resumable (`agent/app/api/v2/file.go:UploadChunkFiles` L1250 → `writeResumableUploadChunk` L1058):
  - The client sends `uploadID`, `filename`, `path`, `chunkIndex/chunkCount`, `offset` and `fileSize`.
  - Upload id and filename must be bare names without separators.
  - Each chunk is written at its offset into a `.part` file in the destination dir. The server rejects an offset beyond the current size and truncates if a chunk overlaps. A non-final chunk may not reach the file size, and the final chunk must end exactly at it.
  - On completion the `.part` file gets the directory's (or existing file's) mode and owner and is renamed into place with an overwrite policy (`finalizeUploadedFile`).
  - Per-upload locks and cancellation (`StopChunkUpload` L1409); a completed id is remembered so a retried final chunk is idempotent; retryable errors are flagged for the client.
- **Download**: direct, chunked (`DownloadChunkFiles` L795), or wget into a directory with progress and stop (`Wget` L1053).
- **Compress/decompress** run as tasks with stop (`Compress` L561, `DeCompress` L640). Extraction goes to a staging dir and is copied in, preserving hard links and ownership (`copyDecompressTree` L698); archive symlink targets are size-limited (`maxArchiveSymlinkTargetSize` in `agent/utils/files/file_op.go`). Tool presence is checked first (`preflightCompressTool`).
- **Permissions/owner**: chmod and chown, recursive, batch (`ChangeMode`, `BatchChangeModeAndOwner` L505); users and groups come from the host (`GetUsersAndGroups`).
- **Search**: name search in the listing, optionally recursive; a separate AI search endpoint.
- **Recycle bin** (`agent/app/service/recycle_bin.go`):
  - `Create` (L84) refuses protected paths, then picks a trash root on the **same mount** as the source (`getClashDir` L200: `<mountpoint>/.1panel_clash`, or the panel's recycle dir for `/`), so the move is a rename.
  - Metadata goes to freedesktop-style `info/*.trashinfo` next to `files/`; the info file is removed again if the move fails.
  - `Reduce` (L143) restores, replacing an existing target. `Clear` (L173) renames each trash dir aside and deletes it in the background.
- **Delete safety** (`agent/utils/files/delete_policy.go:CheckFileDeletePaths` L22): forbids deleting the fixed roots `/`, `/bin`, `/sbin`, `/etc`, `/boot`, `/usr`, `/lib`, `/lib64`, `/dev`, `/proc`, `/sys`, `/root` (`file_op.go:protectedPaths` L55), any path that **contains** the panel data dir, and the trash dirs. Paths are compared lexically, after resolving symlinks (missing paths are resolved component by component with a 40-link limit), and by directory inode. Rename and move run the same check (`ChangeName` L1020).
- **Sensitive reads**: private files under any `.ssh` directory cannot be read through the editor or preview, except `*.pub` (`agent/utils/files/path_filter.go:ShouldDenySensitiveFileRead` L23).
- **Editor**: `GetContent` (L875) detects the encoding and decodes non-UTF-8 (GBK etc.); preview refuses binary types, reads up to 10 MiB, otherwise tails 300 lines (`GetPreviewContent` L914). `SaveContent` (L996) writes **in place without a revision check or atomic rename**, then records history.
- **History**: `FileHistoryService.RecordOperation` (`file_history.go` L129) snapshots saves, deletes, moves; retention by count and total size (`enforceRetention` L524); restore with rollback.

**Mapping to Armilore** (`armilore/src/handlers/files.rs`): the editor is better than 1Panel's (SHA-256 revision, temp file + rename, owner/mode preserved, refuses hard-linked or setuid files, `edit` L129). Delete protection is thinner (`path != root && !bin.starts_with(&path)`, L149) and the recovery move uses `fs::rename` into `panel/data/recovery`, which fails across filesystems (L103).

### g) Terminal

- **Endpoints**: `/hosts/terminal/local`, `/hosts/terminal/ssh?id=`, `/hosts/terminal/container` (`agent/app/api/v2/terminal.go:WsLocalTerminal` L37, `WsHostSSH` L52, `WsContainerTerminal` L71). `cols`/`rows` come in the query (`prepareTerminalSession` L106); demo mode refuses.
- **Local shell** is an SSH session to the host itself using stored credentials (setting `LocalSSHConn`, `agent/app/api/v2/setting.go:loadLocalConn` L267), so it gets a real PTY, the login user's environment and sshd's logging. Container terminals run `docker exec` under a PTY from `creack/pty` (`agent/utils/terminal/local_cmd.go:NewCommand` L32), resized with the `TIOCSWINSZ` ioctl (`ResizeTerminal` L99). Close sends ^C, ^D, `exit`, then SIGTERM and SIGKILL.
- **Protocol**: JSON messages `{type: "cmd"|"resize"|"heartbeat"|"session"|"ai_notice", data, cols, rows, timestamp, id}` (`agent/utils/terminal/ws_msg.go`).
- **Session registry** (`agent/utils/terminal/session.go`):
  - Each session is bound to an identity (user id + auth session id) and kept in a ring buffer.
  - A client may reattach by id within a 30-minute grace period and gets the missed output from its cursor.
  - Only one attachment at a time (close code 4409).
  - Authorization is revalidated every 60 s (code 4410 forces re-auth); keepalive every 30 s.
  - Logout or revocation closes the user's sessions (`Revoke`, called from core `CloseTerminalSessions`).
- **SSH hosts**: stored with groups and connection tests; credentials encrypted (`agent/app/service/host.go`).

**Mapping to Armilore** (`armilore/src/handlers/ops.rs:handle_terminal_socket` L33): pipes into `bash -i`, line-buffered output, text frames, no resize, admin re-check every 5 s (good), `child.kill()` kills only bash.

### h) Firewall

- **Adapter per backend** (`agent/utils/firewall/filter/adapter.go`): `ListRules(scope)`, `BuildCommands(snapshot, changes)` → `CommandBatch` with native commands **and rollback commands** per rule, `RunCommands`, `Rollback`. Providers: firewalld, iptables, nftables, ufw (`agent/utils/firewall/filter/providers/*`). Lifecycle (install state, start/stop/restart) is a separate provider set (`agent/utils/firewall/lifecycle`).
- **Normalized rules** (`filter/model.go`, `normalize.go`): family, protocol, ports/ranges, source/destination, interface, connection states, action, comment, parse status. Rules carry a locator (scope key, position, native id, canonical text). A mutation must find exactly one matching rule or fails with `ErrRuleStale` (`filter/safety.go:LocateRule`), so edits never apply to a rule that moved.
- **Lock-out protection**: a port whitelist for the panel and SSH ports with mandatory sources (`agent/utils/firewall/port_whitelist.go:ValidatePortWhitelist`); matching rules are marked protected and cannot be changed (`ProtectRuleSet`, `GuardMutation`); built-in iptables/nftables base rules (loopback accept, established/related accept, trailing drop) are protected (`IsBuiltinProtectedRule`).
- **Port and IP rules** through the same adapters; persistence through iptables/nftables helpers (`iptables_helper/persistence.go`, `nftables_helper/persistence.go`).
- **Forwarding**: iptables or nftables DNAT plus `net.ipv4.ip_forward` sysctl management (`agent/utils/firewall/forwarding/*`).
- **Docker guard**: inspects published container ports and enforces policies in nftables, because Docker's own iptables rules bypass UFW/firewalld (`agent/utils/firewall/docker_guard/*`).
- **Website creation** opens new site ports as an ignore-error step (`website.go:CreateWebsite`, `ensureFirewallPorts`); panel port changes update firewall rules before restart (`core/app/service/setting.go:UpdatePort` → `proxy_local.UpdatePanelPort`).

**Mapping to Armilore** (`armilore/src/handlers/ops.rs:firewall_status` L221): read-only snapshot parsing `iptables -S`. The roadmap's "rollback if confirmation fails" goes beyond 1Panel, which has no timed auto-revert; combine both: build commands and rollback commands up front, apply, and auto-run the rollback unless the operator confirms within N seconds.

### i) Monitoring

- **Sampler** (`agent/app/service/monitor.go:Run` L429): CPU percent over 3 s, top CPU and memory processes as JSON, load 1/5/15 and "load usage" = load1 / (physical cores × 2 × 0.75), memory percent; insert one `MonitorBase` row. Disk and network counters go through channels to two goroutines that store per-interval rates per device/NIC plus an `all` sum (`saveIODataToDB` L505, `saveNetDataToDB` L565). Counter resets yield 0, not a negative rate.
- **Interval and retention**: `MonitorInterval` seconds (validated 10–43200, `StartMonitor` L707, aligned to the next minute); `MonitorStoreDays` (default 7); every sample deletes rows older than the retention.
- **Storage**: separate `monitor.db` with indexes on `created_at` and `(name, created_at)` built in the background (`agent/init/hook/hook.go:initMonitorDB`, `ensureMonitorIndexes`).
- **Queries**: `LoadMonitorData` (L74) by time range in the host time zone, by param (`all`, `cpu`, `memory`, `load`, `io`, `network`) and device/NIC; returns raw rows (no downsampling in the backend). Options list devices and NICs (`LoadIOOptions`, `LoadNetworkOptions`). Settings and clean endpoints exist (`UpdateSetting`, `CleanData`).
- **Alerts** are a separate module with tasks per metric and delivery methods (`agent/app/service/alert*.go`).

**Mapping to Armilore** (`armilore/src/telemetry.rs`): in-memory 24 h ring of 5 s samples, downsampled to about 240 points per range (`samples_for_range` L227). Data is lost on restart; disk IO is always 0; the disk alert uses the first disk in the list (L172).

### j) Auth and security

| Area | 1Panel | Source |
| --- | --- | --- |
| Lockout and captcha | Captcha after 1 failure; lock after 10 for 5 min; per IP, in memory | `core/init/auth/ip_tracker.go`; `core/app/api/v2/auth.go:Login` L31 |
| MFA | TOTP with configurable interval (default 30 s); two-step login with a 5-min MFA session bound to IP and entrance, 5 attempts; `1pctl reset mfa` | `core/init/auth/mfa_session.go`; `core/app/auth/auth.go:VerifyMFALogin` L130 |
| Passkeys | WebAuthn with user verification required; only with HTTPS and a bind domain; RP id = bind domain; credentials stored encrypted in settings | `core/app/service/auth.go:PasskeyBeginLogin`… |
| Session timeout | Sliding, `SessionTimeout` (default 86400 s); cookie SameSite=Lax, HttpOnly, Secure when HTTPS | `core/init/session/psession/psession.go` |
| CSRF | Server-side token per session, required in a header for unsafe methods | `core/middleware/csrf_protect.go` |
| Entrance | Path sets a cookie; decoy response or 444 drop for others | `core/utils/security/security.go` |
| Bind address / port | `UpdateBindInfo` (address, IPv6) and `UpdatePort` (rejects a listening port, updates the firewall, clears passkeys, restarts) | `core/app/service/setting.go` L366, L419 |
| Bind domain | Host must match | `core/middleware/bind_domain.go` |
| Allowed IPs | CIDR list with trusted proxies | `core/middleware/ip_limit.go` |
| API keys | HMAC with timestamp, validity window, mandatory IP allowlist, multiple keys with expiry and revocation | `core/app/auth/api_auth.go`; `core/app/model/api_key.go` |
| Password policy | Complexity flag, expiry days → code 313 | `core/middleware/password_expired.go`; `core/app/auth/password_policy.go` |
| Password storage | Reversible AES; login password RSA-encrypted in transit | `core/app/auth/auth.go:CheckPassword` L206, `DecryptLoginPassword` L221 |
| Panel TLS | Self-signed via own CA, paste, local file, or an issued cert; temp files validated with `tls.X509KeyPair` + `x509.ParseCertificate` before rename; hot reload via `CertStore` | `core/app/service/setting.go:UpdateSSL` L450, `checkCertValid` L744, `UpdateSystemSSL` L691 |
| Roles | Community: single admin (`Role: "ADMIN"` everywhere); RBAC in xpack | `core/app/auth/auth.go:Login` L24 |
| Lock-out recovery | `1pctl reset mfa|https|entrance|ips|domain|passkey`, `update password|port`, `user-info` | `core/cmd/server/cmd/reset.go`, `update.go` |

### k) Databases

- **Servers** (`agent/app/model/database.go`): name (unique), type, version, from (local app or remote), address, port, initial DB, username, password (AES-encrypted in the repo layer, `agent/app/repo/database.go`), TLS options (CA, client cert/key, skip verify), timeout.
- **Remote servers**: username and password are checked for shell metacharacters (`cmd.CheckIllegal`, `agent/utils/cmd/cmd.go` L18) and must not contain spaces; the connection is tested before saving (`agent/app/service/database.go:CheckDatabase` L130, `Create` L191). Delete checks linked apps (`DeleteCheck` L266).
- **Local servers** are DB apps; SQL runs through `docker exec <container> mysql -uroot -p<pw> -e ...` (`agent/utils/mysql/client/local.go:ExecSQL` L420). Remote servers use native drivers (`agent/utils/mysql/client/remote.go`).
- **Databases and users** (MySQL, `agent/app/service/database_mysql.go`): create with charset/collation and permission (`%`, `localhost`, or IP list; `parseMysqlHosts` L107); system users are protected (`isMysqlSystemUser` L128); user CRUD, password change that also updates apps using the credential (`loadMysqlUserAppTargets` L174, `updateMysqlPasswordAppTargets` L280), grants and revokes, sync of users/grants metadata, import of existing DBs (`LoadFromRemote` L1071, `SyncDB`), delete with "in use by website/app" checks (`deleteCheck` L1152), variables and my.cnf edits (`UpdateVariables` L1363), status. PostgreSQL has a similar set with privileges and superuser; Redis has conf, persistence and password; MongoDB has users and privileges.
- **Backup/restore per DB**: `mysqldump --routines | gzip` (`local.go:Backup` L285); restore streams into `mysql` (`Recover` L318); records like any backup; a pre-restore backup is taken (`backup_mysql.go:handleMysqlRecover` L113).

**Mapping to Armilore** (`armilore/src/handlers/ops.rs:save_db_profile` L454): Armilore stores connection profiles with plaintext passwords and never connects.

---

## 4. Gap analysis against Armilore's shipped modules

Modules follow README_zh "当前已实现".

### 4.1 Service shell and web UI (`src/router.rs`, `src/main.rs`, `src/config.rs`, `src/tls.rs`)

1Panel does better:

- Panel TLS changes are validated before they can break startup: temp files, `tls.X509KeyPair`, rename, hot reload (`core/app/service/setting.go:UpdateSSL` L450, `checkCertValid` L744; `core/server/server.go` L115–L133). Armilore `src/handlers/auth.rs:manage_panel_cert` L424 writes the uploaded PEMs straight over `panel.crt`/`panel.key` after only a `contains("BEGIN CERTIFICATE")` check (L452–L457). A mismatched pair makes `RustlsConfig::from_pem_file` fail at the next start (`src/main.rs:run_server`, L258), and the panel does not come up.
- Port changes are rejected if the port is already listening (`UpdatePort` L419, `common.ScanPort`). Armilore `update_panel_access` L360 only parses the address.
- Allowed-IP CIDR lists and trusted proxies (`core/middleware/ip_limit.go`; `core/utils/common/trusted_proxy.go:ResolveClientIP`). Armilore has neither; `src/handlers/mod.rs:client_ip` always ends up with the TCP peer because `entrance_guard` strips forwarding headers (`src/router.rs` L81). That is safe, but behind a reverse proxy every user shares one rate-limit bucket.
- WebSocket origin check compares host only (`core/middleware/websocket_origin.go`). Armilore compares the full `scheme://host` against its own TLS state (`src/router.rs` L94). Behind a TLS-terminating proxy the browser sends `https://...` while `tls_active` is false, so every POST/PUT/DELETE is rejected with 403.
- A maintenance lock for upgrade/restore (`core/middleware/loading.go:GlobalLoading`).
- CLI escape hatches (`core/cmd/server/cmd/reset.go`): Armilore has `reset-entrance` and `reset-password` only (`src/main.rs` L38–L82). If an admin sets a wrong bind domain, enables TLS behind a proxy, or loses the TOTP device, there is no supported recovery; `reset-password` does not clear MFA.

Adopt: validate-then-rename for TLS with `RustlsConfig::reload_from_pem_file` hot reload; bind test before saving a listen address; `reset-mfa`, `reset-domain`, `reset-tls`, `reset-listen`; trusted-proxy setting used for client IP and for the Origin scheme check.

Armilore already does well: entrance in the API path (no extra cookie), Origin check on all browser requests, security headers, TLS on by default (1Panel defaults to `SSL=disable`, `core/init/migration/migrations/init.go` L92), atomic `panel.json` writes (`src/config.rs:PanelConfig::save` L123), dev mode refusing non-loopback listeners.

### 4.2 Authentication and roles (`src/auth.rs`, `src/handlers/auth.rs`, `src/handlers/ops.rs`)

1Panel does better:

- Two-step MFA with a short-lived server-side MFA session bound to IP, capped attempts (`core/init/auth/mfa_session.go`). Armilore re-sends password and code in one request, and `{"mfa_required": true}` confirms that the password was right (`src/handlers/auth.rs:login` L49).
- Lockout after 10 failures for 5 min with captcha (`ip_tracker.go`) versus Armilore's 10 attempts per IP per 60 s window (`src/handlers/auth.rs` L59–L64). Both are per IP only.
- Sliding idle timeout (`SessionTimeout`, default 1 day) versus Armilore's fixed 7-day session (`src/auth.rs:SESSION_TTL_SECS` L12) with no idle expiry.
- API keys have expiry, mandatory IP allowlist, signed timestamps, revocation and audit of the key id (`core/app/auth/api_auth.go`, `core/app/model/api_key.go`, `core/middleware/operation.go`). Armilore tokens (`src/handlers/ops.rs:create_api_token` L602) never expire, have no CIDR restriction and no owner. An `admin` token can run `run.sh` actions and write any file as root. Changing a password or deleting a member does not revoke tokens (`change_password` deletes sessions and MCP keys only, `src/handlers/auth.rs` L186). All operation logs record `auth_type='session'`, even token calls (`src/db.rs:log_operation` L296, SQL at L308–L309).
- Logout revokes terminal sessions (`core/app/service/auth.go:LogOut`).

Adopt: two-step MFA token; idle timeout with sliding refresh; token `expires_at`, optional CIDR list, `owner_id` with cascade, revoke on password change; correct `auth_type` in audit; verify against a dummy Argon2 hash when the user does not exist and check `enabled` after the password (today a disabled account answers 403 "account disabled" before any password check, L95, which reveals account state).

Armilore already does well: Argon2id (1Panel stores the admin password reversibly); hashed opaque sessions in SQLite that survive restarts and are revocable; MFA enrollment bound to the session with a 5-min pending secret and compare-and-set updates (`mfa_action` L238); real roles and members, which the community 1Panel does not have; password change revokes other sessions in one transaction.

### 4.3 Monitoring (`src/telemetry.rs`, `src/handlers/monitor.rs`)

1Panel does better: persisted samples in a separate DB with retention and indexes; per-device disk IO and per-NIC rates with counter-reset handling; configurable interval; top processes stored with each sample (`agent/app/service/monitor.go:Run` L429, `saveIODataToDB` L505).

Adopt: a `monitor.db` (or a table in a second SQLite file) with 5–60 s sampling, rows per metric family, `created_at` index, retention days, and range queries that downsample in SQL (`GROUP BY created_at / bucket`). Evaluate the disk alert on the mount that holds `/` or the panel root, not `snap.disks.first()` (`src/telemetry.rs` L172). Run alert evaluation off the async thread or keep it cheap; today it takes the global DB mutex every 5 s from a Tokio task.

Armilore already does well: alert rules with open/resolved events (`evaluate_alerts` L377), client-friendly downsampling to about 240 points.

### 4.4 App store (`src/handlers/apps.rs`, `src/app_actions.rs`, `src/store.rs`)

1Panel does better:

- **Process control**: process groups killed on timeout (`agent/utils/cmd/cmdx.go:run` L311). Armilore uses `kill_on_drop(true)` on `bash` only (`src/handlers/apps.rs` L346), so a timed-out `run.sh` leaves `docker pull`/`apt` children running while the package is free for another action.
- **Live logs**: output streamed to the task log file (`cmdx.go` `CustomWriter`; `agent/app/task/task.go:NewTask`). Armilore buffers all output in memory with `wait_with_output()` (L371) and truncates afterwards (`combine_output` L394), so a chatty script can use unbounded memory, and the UI sees nothing until the end. `GET /tasks` returns up to 100 outputs of up to 512 KiB each (`list_tasks` L105).
- **State machine**: `Installing/Upgrading/Uninstalling/InstallErr/UpErr/...` with messages, reconcile at boot, and status probes (`app_operation_status.go`, `app_install.go:SyncAll` L707). Armilore has `installed` true/false only (`src/store.rs:set_app_installed` L254); a failed or interrupted install leaves no trace in the app state, and `jobs::start` marks tasks `interrupted` without touching `app_states` (`src/jobs.rs` L198).
- **Upgrade safety**: staging, snapshot, backup and phase-aware rollback (`app_upgrade.go`). Armilore runs `run.sh upgrade` and trusts the exit code.
- **Pre-checks**: port conflicts against installs, websites and listening sockets (`app_utils.go:checkPortExistWithProtocol` L102), install limits, dependency checks before uninstall (`app_install.go:DeleteCheck` L939). Armilore lets you uninstall the Nginx package while websites depend on it.
- **Compatibility gating**: per-version panel minimum, architectures (`app_sync_task.go:processOneApp` L154; `app.go:GetAppUpdate` L908). Armilore's manifest reader ignores `schema_version`, `compatibility`, `lifecycle`, `alternatives`, `driver` and `mounts` (`src/store.rs:RawManifest`), so an app marked `os: [linux]`, `architectures: [amd64, arm64]` or `distributions: [debian, ubuntu]` runs anywhere, and the `system` alternative of `armilore-appstore/apps/nginx/data.yml` cannot be selected (`ARMILORE_DEPLOYMENT` always comes from the top-level `deployment`, `execute_action` L304).
- **Catalog updates**: versioned index, atomic persist, take-down handling (`app.go:SyncAppListFromRemote` L1033). Armilore reads a local directory on every request (`list_packages` L136).
- **Global serialization**: 1Panel checks scope/resource tasks; Armilore only blocks two running tasks for the same package (L212), so two packages can run `apt`/`dpkg` at the same time and hit the dpkg lock.

Adopt: §5 P0-4, P1-1, P1-2, P1-3, P1-4.

Armilore already does well: actions and fields resolved from the manifest, not trusted from the client; anchored `pattern`s, `options`, catalog version choices, unknown-field rejection, length and control-character limits (`prepare_action` L22); secrets via stdin instead of `.env` or argv; canonicalized script path inside the catalog (`app_paths` L281); state persisted before the task is marked successful (L249–L256). 1Panel checks ports for conflicts but never enforces a form field's `required` or `rule` on the server.

### 4.5 Websites (`src/handlers/websites.rs`, `src/site_config.rs`)

1Panel does better: listen/port model with IPv6 and multiple domains, conflict checks across sites, apps and sockets (`website_utils.go:getWebsiteDomains` L1443, `checkWebsitePort` L1504); ACME challenge location in every server block; logs per site with rotation; journaled multi-file creation (`websiteCreateFiles`); stop page instead of disabling; default site; linkage to apps (proxy updated when the app port changes).

Adopt: add `listen [::]:80`, extra domains (unique per port), punycode via the `idna` crate, a shared `/.well-known/acme-challenge` webroot location (already in `armilore-appstore/apps/nginx/templates/site.conf.tmpl`), and the journal pattern once a site owns more than one file. Coordinate website applies with Nginx package actions (one lock or a "resource busy" check), because `WEBSITE_APPLY_LOCK` (L23) does not cover `run.sh reload/restart/upgrade` on the Nginx package. Consider driving paths from the catalog's `driver` block (`config_dir`, `enabled_dir`, `log_dir`, `file_pattern`, `test_action`, `reload_action`) instead of hard-coding `<root>/server/nginx` (`src/site_config.rs:NginxPaths::from_root` L17).

Armilore already does well: id-based file names (1Panel derives paths from a free-text alias; I found no server-side pattern check on `Alias` in `request.WebsiteCreate` or `CreateWebsite`); strict domain/upstream/docroot validation against config injection (`normalize_domain` L37, `normalize_upstream` L65, `resolve_docroot` L84) with unit tests; atomic write + fsync + rollback of both config and enabled symlink (`attempt_apply` L601) versus 1Panel's non-atomic restore (`nginxCheckAndReload`); persisted apply status and error (`mark_application` L687); delete keeps the document root, whereas 1Panel deletes `sites/<alias>` including `index/` (`website_utils.go:delNginxConfig` L775).

### 4.6 Files (`src/handlers/files.rs`)

1Panel does better: protected system paths and data-dir ancestors with symlink and inode checks (`delete_policy.go`); per-mount trash so deletes never cross filesystems (`recycle_bin.go:getClashDir` L200); history retention by count and size (`file_history.go:enforceRetention` L524); `.ssh` private files hidden from the editor (`path_filter.go`); chunked resumable upload, download, compress/extract, chmod/chown, search.

Adopt: the protected list and ancestor rule (today `/etc`, `/usr`, `/boot` or `/opt/armilore/panel` can be moved away; moving `/usr` breaks the host immediately), a trash root per mount (or a copy+fsync+delete fallback on `EXDEV`), retention for `panel/data/recovery` (every save stores a full copy forever, `keep` L94), and the resumable upload protocol when uploads land.

Armilore already does well: optimistic concurrency with SHA-256 revision checked twice (before and inside the write lock), temp file + rename, owner and mode preserved, refusal of hard-linked or setuid/setgid files (`edit` L129), symlink refusal on open (`resolve` L27), size and NUL checks (`text` L44). 1Panel's `SaveContent` (L996) has none of the concurrency or atomicity.

### 4.7 Cron and backups (`src/jobs.rs`, `src/handlers/ops.rs`)

1Panel does better: job types, retries and timeouts per job, per-run task logs, retention for logs and backups, alerts, stop, run-once, time zones (`cronjob_helper.go`); restore with pre-restore backup and metadata validation (`backup_website.go:handleWebsiteRecover` L75); multi-target upload with primary/secondary semantics (`backup.go:uploadWithMapWithContext` L475); encrypted archives; credential-encrypted accounts.

Adopt: restore for the SQLite snapshot (stop schedulers, take a safety snapshot, validate `integrity_check` and schema, swap under a maintenance lock, reopen the connection); a `target` abstraction (local, S3, SFTP, WebDAV) with the primary-copy rule; per-run logs and retention; a job-type enum (`backup`, `verify`, `shell`, `curl`, `site-backup`, `log-rotate`) with timeout and retry columns.

Armilore already does well: idempotent minute slots (`schedule_runs` primary key, `launch` L160); schedules disabled during the schema change instead of silently re-enabled (`src/db.rs` migration); snapshot integrity check, digest and hard-link publish; retention that verifies the digest before deleting (`snapshot` L102); a single backup lease (`lock` L11).

Small issues: `delete_schedule` (`src/handlers/ops.rs` L205) leaves `schedule_runs` and `backup_artifacts` rows behind; UTC only.

### 4.8 Read-only host views and records (containers, firewall, nodes, DB profiles, audit log)

- Containers: `docker ps -a` without a timeout (`src/handlers/ops.rs:list_containers` L120); a hung Docker daemon hangs the request. 1Panel uses the Docker SDK with contexts. Use the Docker socket API (bollard) with timeouts.
- Firewall: read-only parse (§3h); follow the adapter + rollback-commands design when it becomes writable.
- Nodes: inventory only; see §1.1 for the agent design.
- DB profiles: plaintext passwords (`save_db_profile` L454), no connection test. 1Panel encrypts and tests before saving (`database.go:CheckDatabase` L130).
- Audit log: last 120 rows, `auth_type` always `session` (`src/db.rs` L308). 1Panel records method, path, user agent, latency, API key id and a localized description centrally (`core/middleware/operation.go`).

### 4.9 Terminal (`src/handlers/ops.rs:terminal_ws` L22)

1Panel does better: real PTY (SSH to localhost or `creack/pty`), resize, heartbeat, reattach, revocation on logout (§3g).
Adopt: `portable-pty` (or `pty-process`) in a new process group, JSON frames `{type, data(base64), cols, rows}`, `TIOCSWINSZ` on resize, kill the process group on close, close on logout and session revocation.
Armilore already does well: admin-only, refuses API tokens (`user.id == 0`), requires an `Origin` header, re-checks authorization every 5 s.

### 4.10 MCP (`src/handlers/ops.rs` L642–L775)

1Panel's MCP gateway shows the data model to aim for: credentials with token hash, encrypted secret for reveal, expiry, revision, request-id idempotency, node scope; per-tool grants with a policy hash; invocation audit with status, duration and recovery of interrupted calls at startup (`core/app/model/mcp.go`; `core/server/server.go:Start` calls `RecoverInterruptedInvocations`). Armilore has a table `mcp_logs` that is never written and an advertised `/mcp/rpc` route that does not exist.

### 4.11 Frontend and i18n

Backend error strings in Armilore are English literals. If they are to be localized, return a stable error code plus parameters and localize in the SPA (or on the server per request), not with 1Panel's global localizer.

---

## 5. Recommendations

Effort: S ≈ under a day, M ≈ a few days, L ≈ a week or more.

### P0: correctness or safety in shipped features, or the cheapest roadmap unblockers

| # | Recommendation | Value | Effort | 1Panel source to read |
| --- | --- | --- | --- | --- |
| P0-1 | **CLI lock-out recovery**: `reset-mfa --username`, `reset-domain` (disable bind domain), `reset-tls` (switch to HTTP or regenerate the self-signed pair), `reset-listen`; root check; revoke sessions | Every shipped lock-out feature (MFA, bind domain, TLS, listen) gets an escape hatch | S | `core/cmd/server/cmd/reset.go`, `update.go`, `user-info.go` |
| P0-2 | **Panel TLS upload**: parse both PEMs, prove the key matches (`rustls::crypto::ring::sign::any_supported_type` + `CertifiedKey::keys_match`; both exist in the locked rustls 0.23.49, `src/crypto/signer.rs` L190), write `.tmp` files with mode 0600, fsync, rename; keep the `RustlsConfig` handle in `AppState` and hot-reload with `reload_from_pem_file` (axum-server 0.7.3, `src/tls_rustls/mod.rs` L263) instead of "restart required"; same for `regenerate_self_signed` and `src/tls.rs:ensure_panel_cert` | Prevents a panel that cannot start after a bad upload | S | `core/app/service/setting.go:UpdateSSL` L450, `checkCertValid` L744, `UpdateSystemSSL` L691; `core/server/server.go` L115–L133 |
| P0-3 | **Real certificate metadata** in `create_certificate`: parse the leaf for not_before/not_after, SANs, issuer; DER SHA-256 fingerprint; reject key mismatch; derive domains from the certificate | Displayed expiry is fabricated today; ACME renewal and site binding need true dates | S | `agent/app/service/website_ssl.go:Upload` L878 |
| P0-4 | **Process control for app actions** (and the terminal): `tokio::process::Command::process_group(0)` (present in the locked tokio 1.55.0, `src/process/mod.rs` L790), `killpg` (via `nix` or `libc`) on timeout or cancel; stream stdout/stderr to `panel/logs/tasks/<id>.log` with a byte cap; store only a tail in SQLite; add `GET /tasks/{id}/log?offset=` returning lines, status and an end flag; a cancel endpoint | Timeouts really stop children; bounded memory; live progress in the UI | M | `agent/utils/cmd/cmdx.go:run` L311; `agent/app/task/task.go:NewTask`; `agent/app/service/task.go:ReadByLine`; `agent/app/api/v2/task.go` |
| P0-5 | **File-manager delete safety**: protected roots (`/`, `/bin`, `/sbin`, `/etc`, `/boot`, `/usr`, `/lib`, `/lib64`, `/dev`, `/proc`, `/sys`, `/root`) and any ancestor of the Armilore root, compared after symlink resolution and by inode; trash per mount point (or copy+fsync+delete on `EXDEV`); retention for recovery copies | Shipped full-host file manager can currently move system directories away, and fails to delete on other filesystems | S–M | `agent/utils/files/delete_policy.go:CheckFileDeletePaths`; `agent/utils/files/file_op.go:protectedPaths` L55; `agent/app/service/recycle_bin.go:getClashDir` L200; `agent/app/service/file_history.go:enforceRetention` L524 |
| P0-6 | **API token hardening**: `expires_at`, optional CIDR allowlist, `owner_id` with cascade delete, revoke on password change; record `auth_type='token'` and the token id in audit; constant-time not needed (hash lookup) | An admin token is root-equivalent and currently immortal | S–M | `core/app/model/api_key.go`; `core/app/auth/api_auth.go:APIAuthMiddleware`; `core/middleware/operation.go:OperationLog` L39 |
| P0-7 | **Versioned migrations**: a `schema_migrations(id TEXT PRIMARY KEY, applied_at)` table or `PRAGMA user_version`, ordered Rust functions, each in a transaction | Every roadmap item changes the schema; today only one ad-hoc column probe exists (`src/db.rs:migrate` L38) | S | `agent/init/migration/migrate.go`; `agent/init/migration/migrations/init.go` |
| P0-8 | **Listen/port pre-check**: try `TcpListener::bind` on the new address (unless it equals the current one) before saving; refuse ports used by managed sites | Avoids a panel that cannot start after restart | S | `core/app/service/setting.go:UpdatePort` L419 |

### P1: next roadmap steps, done safely

| # | Recommendation | Value | Effort | 1Panel source to read |
| --- | --- | --- | --- | --- |
| P1-1 | **App state machine and reconcile**: `app_states.status` (`installing`, `upgrading`, `uninstalling`, `running`, `stopped`, `error`), `message`, `task_id`, `updated_at`; set the pending state when the task starts; at boot turn pending states into `error: interrupted`; reconcile against the last task with a compare-and-set on `updated_at`; run the catalog's `lifecycle.verify` probe (`status` action) to refresh | Users see failed and interrupted installs; uninstall is possible after a partial install | M | `agent/app/service/app_operation_status.go:reconcileAppInstallTaskFailure` L40; `agent/app/service/app_install.go:SyncAll` L707, `syncAppInstallStatus` L1155; `agent/app/service/app_utils.go:synAppInstall` L1535 |
| P1-2 | **Upgrade with snapshot, backup and rollback** around `run.sh upgrade`: snapshot the package's declared `mounts`/config paths, optional data backup (keep 3), run `upgrade`, run `verify`, restore on failure with phase awareness; per-package lock | The roadmap's "upgrade loop" without data loss | L | `agent/app/service/app_upgrade.go:upgradeInstall` L92, `prepare` L205, `cutover` L419, `rollback` L613, `createUpgradeFileSnapshot` L974 |
| P1-3 | **Compatibility and alternatives**: parse `schema_version`, `compatibility.{min_panel, os, architectures, distributions}`, `lifecycle`, `alternatives`; refuse unsupported hosts before running; let the user pick a deployment alternative and pass it as `ARMILORE_DEPLOYMENT` | Prevents running packages on hosts they do not support; makes system Nginx reachable | S–M | `agent/app/service/app_sync_task.go:processOneApp` L154; `agent/app/service/app.go:GetAppUpdate` L908; `agent/app/model/app.go` (`Architectures`, `RequiredPanelVersion`) |
| P1-4 | **Dependency and port checks**: refuse `uninstall` of the web-server package while websites exist (show the list); check `port` fields against other packages, websites and listening sockets; serialize package-manager actions host-wide | Prevents breaking sites and dpkg lock collisions | S–M | `agent/app/service/app_install.go:DeleteCheck` L939; `agent/app/service/app_utils.go:checkPort` L60, `checkPortExistWithProtocol` L102 |
| P1-5 | **ACME issuance and renewal**: `instant-acme`; HTTP-01 through a shared webroot location in every managed server block; DNS-01 via a provider trait (start with Cloudflare and a manual TXT flow); `status='applying'` compare-and-set; per-certificate log; renew under 30 days (72 h for IP) on a 6-hour schedule; deploy PEMs to all bound sites then one `nginx -t` + reload; panel cert reload if bound; optional post-deploy hook | The HTTPS roadmap item | L | `agent/app/service/website_ssl.go:obtainSSL` L436, `reloadSystemSSL` L355, `SyncSystemSSL` L388; `agent/app/repo/website_ssl.go:TryMarkApplying` L99; `agent/utils/ssl/client.go`; `agent/cron/job/ssl.go` |
| P1-6 | **Secrets at rest**: XChaCha20-Poly1305 (AEAD) with a random 32-byte key in `panel/conf/secret.key` (0600, outside the DB, excluded from DB snapshots); encrypt DB-profile passwords, future DNS/backup credentials and TOTP secrets; rotate on demand | Plaintext secrets in SQLite and in every backup today | S–M | `agent/utils/encrypt/encrypt.go` (pattern only; do not copy AES-CBC); `agent/app/repo/database.go` (encrypt on write, decrypt on read) |
| P1-7 | **Persisted monitoring**: second SQLite file for samples, configurable interval and retention (default 7 days), per-disk IO and per-NIC rates, SQL-side downsampling; fix the disk alert target | History survives restarts; disk IO stops being 0 | M | `agent/app/service/monitor.go:Run` L429, `StartMonitor` L707, `saveIODataToDB` L505; `agent/init/hook/hook.go:initMonitorDB`; `agent/init/db/db.go` |
| P1-8 | **Restore with safety net**: maintenance lock (reject writes while active), safety snapshot before restore, validate integrity and schema, swap files, reopen DB, roll back to the safety snapshot on failure; later the same pattern for sites and apps | The backup roadmap's restore flow | M | `agent/app/service/backup_website.go:handleWebsiteRecover` L75, `checkValidOfWebsite` L320; `core/middleware/loading.go:GlobalLoading`; `core/cmd/server/cmd/restore.go` |
| P1-9 | **Login hardening**: two-step MFA token (5 min, IP-bound, 5 attempts); dummy-hash verification for unknown users; check `enabled` after the password; per-account failure counter in addition to per IP; TOTP replay guard (remember the last accepted step) | Closes enumeration and brute-force gaps in a shipped feature | S | `core/init/auth/mfa_session.go`; `core/init/auth/ip_tracker.go`; `core/app/auth/auth.go:VerifyMFALogin` L130 |
| P1-10 | **Session idle timeout** with sliding refresh (configurable, default 24 h), absolute cap, list and revoke own sessions | Shorter exposure of stolen cookies | S | `core/init/session/psession/psession.go:RefreshIfNeeded` L158; `core/middleware/session.go` |
| P1-11 | **PTY terminal** with resize, heartbeat and process-group kill; close on logout | The terminal roadmap item | M | `agent/utils/terminal/local_cmd.go`, `ws_msg.go`, `session.go`; `agent/app/api/v2/terminal.go` |
| P1-12 | **Trusted proxies and allowed IPs**: CIDR allowlist; client IP from `X-Forwarded-For` only when the peer is trusted; use the forwarded proto for the Origin check | Rate limiting, audit and CSRF checks that work behind a reverse proxy | S | `core/middleware/ip_limit.go:WhiteAllow`; `core/utils/common/trusted_proxy.go:ResolveClientIP` |
| P1-13 | **Resumable chunked upload and download** | The file roadmap item | M | `agent/app/api/v2/file.go:writeResumableUploadChunk` L1058, `UploadChunkFiles` L1250, `DownloadChunkFiles` L795 |
| P1-14 | **Website listen model**: IPv6 listen, extra domains unique per port, punycode, ACME challenge location, per-site log rotation job | Prerequisite for HTTPS and real sites | M | `agent/app/service/website_utils.go:getWebsiteDomains` L1443, `checkWebsitePort` L1504; `agent/cmd/server/nginx_conf/website_default.conf`; `agent/app/service/cronjob_helper.go:handleCutWebsiteLog` L351 |

### P2: later

| # | Recommendation | Value | Effort | 1Panel source to read |
| --- | --- | --- | --- | --- |
| P2-1 | Central audit layer with per-route metadata (resource, action, body keys, redaction) and latency | Consistent audit, fewer missed `log_operation` calls | M | `core/middleware/operation.go:OperationLog` L39 |
| P2-2 | Typed error codes with parameters for UI localization | Localized backend errors | S–M | `agent/buserr/errors.go`; `agent/i18n/i18n.go` |
| P2-3 | Cron job types: shell (user, timeout, retry), curl with `--`, site/app backup, log rotation; per-run logs; retention; notifications | Cron roadmap | M | `agent/app/service/cronjob_helper.go:loadTask` L94, `removeExpiredBackup` L426, `removeExpiredLog` L472 |
| P2-4 | Backup targets (S3, SFTP, WebDAV) behind one trait; primary/secondary upload semantics; encrypted archives with `age` | Off-site copies | M–L | `agent/utils/cloud_storage/cloud_storage_client.go`; `agent/app/service/backup.go:uploadWithMapWithContext` L475 |
| P2-5 | Firewall writes through adapters that emit commands and rollback commands, protected panel/SSH whitelist, stale-rule detection, timed auto-revert | Firewall roadmap without lock-outs | L | `agent/utils/firewall/filter/adapter.go`, `safety.go`; `agent/utils/firewall/port_whitelist.go` |
| P2-6 | Database profiles: connection test before saving, encrypted password, later users/grants through native drivers (no passwords in argv) | DB roadmap | M | `agent/app/service/database.go:CheckDatabase` L130, `Create` L191; `agent/app/service/database_mysql.go` |
| P2-7 | Node agent: same handlers over a unix socket locally and mTLS remotely with node-id pinning | Multi-node roadmap | L | `agent/server/server.go:Start`; `agent/middleware/certificate.go`; `core/init/router/proxy.go:Proxy` L41 |
| P2-8 | Panel self-upgrade: download, verify signature and checksum, back up binary and DB, step-wise rollback, `restore` CLI | Delivery roadmap | M | `core/app/service/upgrade.go:Upgrade` L146, `handleBackup` L466, `handleRollback` L494; `core/cmd/server/cmd/restore.go` |
| P2-9 | Signed catalog index with per-package SHA-256 and a minimum panel version | App store trust | M | `agent/app/service/app.go:GetAppUpdate` L908, `app_utils.go:downloadApp` L981 (shows what is missing) |
| P2-10 | MCP credentials, per-tool grants, invocation audit, recovery of interrupted calls | MCP roadmap | M | `core/app/model/mcp.go`; `core/app/service/mcp*.go` |
| P2-11 | Hide `.ssh` private keys from the editor; editor charset detection | Defense in depth, usability | S | `agent/utils/files/path_filter.go:ShouldDenySensitiveFileRead` L23; `agent/app/service/file.go:GetContent` L875 |
| P2-12 | Docker via the socket API with timeouts | Requests cannot hang on a stuck daemon | S | `agent/utils/docker` |
| P2-13 | DB connection pool and `spawn_blocking` for Argon2 in `change_password`/`mfa_action` | Async threads not blocked | S | `agent/utils/common/sqlite.go:GetDBWithPath` (pool settings) |

---

## 6. Armilore bugs and risks noticed

Ordered by impact.

1. **Bad panel certificate upload can stop the panel from starting.** `src/handlers/auth.rs:manage_panel_cert` L452–L457 checks only for the substrings `BEGIN CERTIFICATE`/`PRIVATE KEY`, writes cert and key separately with `fs::write` (not atomic, key mode not set), and the next start fails in `RustlsConfig::from_pem_file` (`src/main.rs:run_server`). `regenerate_self_signed` (L437–L438) and `src/tls.rs:ensure_panel_cert` (L91–L92) use the same non-atomic writes.
2. **No supported recovery from several lock-outs.** There is no CLI to disable MFA, bind domain or TLS, or to change the listen address (`src/main.rs` commands). `reset-password` leaves MFA on.
3. **Timed-out app actions leave child processes running.** `kill_on_drop(true)` on `bash` only (`src/handlers/apps.rs` L346, timeout L371). The package lock is released while `docker pull`/`apt` continue.
4. **Unbounded memory for action output.** `wait_with_output()` (L371) collects everything; truncation to 512 KiB happens afterwards (`combine_output` L394).
5. **Manual certificate metadata is invented.** `not_after = now + 365 days` and the fingerprint is SHA-256 of the PEM text; domains come from the request; no key/certificate match check (`src/handlers/websites.rs` L840, L846).
6. **File manager can move system directories.** Only `/` and ancestors of the recovery dir are protected (`src/handlers/files.rs` L149); `/etc`, `/usr`, `/boot` can be "deleted" (moved) on full-host Linux.
7. **Delete fails across filesystems.** `fs::rename` into `panel/data/recovery` returns `EXDEV` for other mounts (`src/handlers/files.rs` L103), so files on another disk cannot be deleted at all.
8. **Recovery copies grow without limit.** Every save stores the previous full content (`keep` L94); there is no retention or cleanup.
9. **API tokens never expire and survive password changes and member deletion**; operation logs record `auth_type='session'` for token calls (`src/handlers/ops.rs:create_api_token` L602; `src/handlers/auth.rs:change_password` L186; `src/db.rs` L308–L309).
10. **Listen address changes are not bind-tested** (`src/handlers/auth.rs:update_panel_access` L374); a used port leaves the panel unable to start after restart.
11. **Origin check breaks behind a TLS-terminating reverse proxy.** `src/router.rs` L94 compares against `http://host` when panel TLS is off, while the browser sends `https://host`.
12. **Account state enumeration and timing differences at login.** A disabled account answers 403 before the password is checked (`src/handlers/auth.rs` L95); unknown users skip Argon2, which is measurably faster.
13. **App state does not reflect failed or interrupted installs.** Only `installed` true/false is stored (`src/store.rs:set_app_installed` L254); `jobs::start` marks tasks `interrupted` but leaves `app_states` untouched (`src/jobs.rs` L198).
14. **Catalog compatibility is ignored.** `compatibility`, `lifecycle`, `alternatives`, `driver` and `mounts` in `data.yml` are not parsed (`src/store.rs:RawManifest`), so OS/architecture/distribution limits are not enforced and the `system` deployment alternatives are unreachable.
15. **Uninstalling the Nginx package is not blocked while websites depend on it** (`run_task` has no dependency check).
16. **Disk alert watches an arbitrary disk** (`src/telemetry.rs` L172 uses `snap.disks.first()`).
17. **`docker ps` without a timeout** (`src/handlers/ops.rs:list_containers` L120).
18. **DB profile passwords are stored in plaintext** (`src/handlers/ops.rs` L466) and also end up in every SQLite snapshot; TOTP secrets and certificate private keys are plaintext too.
19. **Blocking work on async threads.** `change_password` and `mfa_action` call Argon2 synchronously; every DB access holds one global `Mutex<Connection>` from async handlers (`src/db.rs:with_conn` L27).
20. **Minor**: `delete_schedule` leaves `schedule_runs` and `backup_artifacts` rows (`src/handlers/ops.rs` L205); member creation accepts 8-character passwords while password change requires 12 (`create_member` L532 vs `change_password`); the `options` check in `prepare_action` compares the whole value, so a `multiple` field with `options` would reject comma-separated choices (`src/app_actions.rs` L22; current catalog uses `pattern` instead); `list_packages` reads every `data.yml` from disk on each `/apps` and `/overview` call.

---

## Appendix: file index for implementers

| Topic | 1Panel files |
| --- | --- |
| Proxy core→agent | `core/init/router/proxy.go`, `core/init/proxy/proxy.go`, `core/middleware/helper.go`, `core/utils/req_helper/proxy_local/req_to_local.go`, `agent/server/server.go`, `agent/middleware/certificate.go` |
| Middleware | `core/init/router/router.go`, `core/middleware/*.go`, `core/utils/security/security.go`, `core/init/session/psession/psession.go`, `core/init/auth/*.go`, `core/app/auth/*.go` |
| Envelope, errors, i18n | `agent/app/api/v2/helper/helper.go`, `agent/app/dto/common_res.go`, `agent/buserr/errors.go`, `agent/i18n/i18n.go`, `agent/init/validator/validator.go` |
| Tasks and commands | `agent/app/task/task.go`, `agent/app/service/task.go`, `agent/app/api/v2/task.go`, `agent/utils/cmd/cmdx.go` |
| Startup and recovery | `core/server/server.go`, `agent/server/server.go`, `agent/init/hook/hook.go`, `agent/init/business/business.go`, `agent/init/db/db.go`, `agent/utils/common/sqlite.go` |
| Migrations and settings | `agent/init/migration/migrate.go`, `agent/init/migration/migrations/init.go`, `core/init/migration/migrations/init.go`, `core/init/viper/viper.go` |
| App store | `agent/app/service/app.go`, `app_sync_task.go`, `app_install.go`, `app_upgrade.go`, `app_utils.go`, `app_operation_status.go`, `agent/app/repo/app_detail.go` |
| Websites | `agent/app/service/website.go`, `website_utils.go`, `nginx_utils.go`, `website_proxy.go`, `website_rewrite.go`, `website_auth_basic.go`, `website_listen.go`, `agent/cmd/server/nginx_conf/` |
| SSL | `agent/app/service/website_ssl.go`, `website_ca.go`, `agent/app/repo/website_ssl.go`, `agent/utils/ssl/*`, `agent/cron/job/ssl.go`, `core/app/service/setting.go` |
| Cron | `agent/cron/cron.go`, `agent/app/service/cronjob.go`, `cronjob_helper.go`, `cronjob_backup.go`, `agent/app/model/cronjob.go` |
| Backups | `agent/app/service/backup*.go`, `agent/utils/cloud_storage/*`, `agent/utils/files/tar_gz.go` |
| Files | `agent/app/api/v2/file.go`, `agent/app/service/file.go`, `recycle_bin.go`, `file_history.go`, `agent/utils/files/delete_policy.go`, `file_op.go`, `path_filter.go`, `utils.go` |
| Terminal | `agent/app/api/v2/terminal.go`, `agent/utils/terminal/*` |
| Firewall | `agent/utils/firewall/**`, `agent/app/service/firewall*.go`, `forward.go` |
| Monitoring | `agent/app/service/monitor.go`, `agent/app/model/monitor.go`, `agent/app/repo/monitor.go` |
| Databases | `agent/app/service/database*.go`, `agent/utils/mysql/client/*`, `agent/app/repo/database.go` |
| CLI and upgrade | `core/cmd/server/cmd/*.go`, `core/app/service/upgrade.go` |
