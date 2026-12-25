# Reference study: 1Panel and AcePanel

Armilore borrows ideas, not code, from two mature Go panels. The detailed notes cite source files
and functions:

- [1panel-backend.md](1panel-backend.md): 1Panel v2 (`core` + `agent`, Gin, GORM), read at `dfc2a70`.
- [acepanel-backend.md](acepanel-backend.md): AcePanel (go-chi, GORM, Wire, `pkg/webserver` dialects).
- [frontend-ux.md](frontend-ux.md): both Vue frontends compared with the Armilore React app.

Line numbers in the notes refer to those checkouts and will drift.

## Adopted

| Pattern | Source | Armilore change |
| --- | --- | --- |
| Policy declared once per route, not per handler | AcePanel `internal/route` | `AuthUser` / `AdminUser` extractors |
| Versioned, append-only migrations | both | `schema_migrations` table |
| Recovery CLI for every lock-out feature | 1Panel `core/cmd/server/cmd/reset.go`, AcePanel `internal/command` | `reset-mfa`, `reset-tls`, `reset-domain`, `reset-listen` |
| Process-group execution, group kill on timeout and cancel | both (`cmdx.go`, `pkg/shell/exec.go`) | task runner |
| Per-task log file, live log endpoint, cancel, single queue for host changes, restart reconciliation | both task systems | task runner |
| Validate a TLS pair (parse, key match, SANs, expiry) before cutover, then atomic rename | 1Panel `UpdateSSL`, AcePanel `pkg/cert` | panel and site certificates |
| Catch-all default server and a stop page for disabled sites | AcePanel `pkg/webserver/nginx` | site apply |
| Delete protection for system paths, per-filesystem trash, retention | 1Panel `delete_policy.go`, `recycle_bin.go` | file manager |
| API tokens bound to an owner, with expiry and cascade delete | both | tokens |
| One confirm dialog, status badge, error layer, copy fallback | both frontends | web components |

## Deliberately not adopted

- Reversible password storage, AES-CBC without a MAC, and encryption keys stored in the same
  database (1Panel). Armilore keeps Argon2id; secrets at rest will use an AEAD with a key file.
- Shell commands built by string formatting (AcePanel's guide explicitly ignores injection).
  Armilore keeps argv and passes secrets over stdin.
- HTTP 200 for errors and a process-wide server-side locale. Armilore returns real status codes,
  and the SPA translates.
- Unsigned upgrades and app packages. The appstore already supports Ed25519 signatures.
- Wire-style dependency injection and global mutable state. Armilore passes `AppState`.

## Backlog

P0 means it fixes correctness or safety in shipped features, or is the cheapest unblocker.

### P0

- **Lockout recovery:** CLI recovery commands, plus a bind-domain guard that checks the current `Host`.
- **TLS uploads (panel and sites):** parse and key-match the pair, take SANs and expiry from the certificate, write atomically.
- **Task runner:** process groups, a single queue for host changes, a live log, cancel, and reconciliation after a restart.
- **nginx:** a default server and a stop page, `Host` and WebSocket proxy headers, and reload only if nginx is running.
- **File manager:** protect system paths, fall back to copy and delete across filesystems, and expire recovery copies.
- **API tokens:** an owner, expiry, cascade delete, and a correct `auth_type` in the audit log.
- **Versioned migrations.**
- **Web components:** a confirm dialog on every destructive action, an error layer with 401 handling, copy on plain HTTP, and a status badge.

### P1

- Drive nginx from the appstore `driver` block (standalone and system Nginx).
- ACME (HTTP-01 and DNS-01) with renewal and site binding.
- Real PTY terminal.
- Persisted monitoring with retention.
- Trusted proxies for client IP and the Origin check.
- Secrets at rest.
- Firewall rules with a confirm-or-rollback timer.
- App state machine with an upgrade rollback.
- Paginated list endpoints.
- CodeMirror editor.
- Website edit UI.
