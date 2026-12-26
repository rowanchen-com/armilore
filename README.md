<p align="center">
  <a href="https://github.com/rowanchen-com/armilore">
    <img src=".github/assets/armilore.png" alt="Armilore" width="84" />
  </a>
</p>

<h1 align="center">Armilore</h1>

<p align="center">
  <strong>A self-hosted Linux server operations panel — being rewritten in Rust and React.</strong><br />
  <sub>Early MVP · not production-ready</sub>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/github/license/rowanchen-com/armilore?color=2563eb&style=flat-square" alt="License: MIT" /></a>
  <img src="https://img.shields.io/badge/status-early%20MVP-f59e0b?style=flat-square" alt="Status: early MVP" />
  <img src="https://img.shields.io/badge/platform-Linux-475569?style=flat-square" alt="Platform: Linux" />
</p>

<p align="center">
  <a href="README.md"><img alt="English" src="https://img.shields.io/badge/English-2563eb?style=for-the-badge" /></a>
  <a href="README_zh.md"><img alt="简体中文" src="https://img.shields.io/badge/简体中文-e2e8f0?style=for-the-badge" /></a>
</p>

---

## Overview

**Armilore** is an open-source, self-hosted operations panel for Linux servers. This repository is **in the middle of a rewrite**: the backend is Rust (Axum, rusqlite, rust-embed) and the frontend is React 19 + TypeScript + Tailwind CSS v4. It is **early MVP** software — only a small part of the product exists, APIs and storage layouts can change, and it is **not ready for production**.

> The earlier Go and Vue 3 instructions are obsolete. The sections below describe available operations and known limitations.

The long-term goal is still a single, self-hostable control panel for everyday Linux server work. **Roadmap** coverage includes the App Store, websites & HTTPS, runtimes, databases & containers, files, terminal, scheduled tasks, backups, logs, firewall, nodes, members & tokens, and MCP. Application packages live in the separate [armilore-appstore](https://github.com/rowanchen-com/armilore-appstore) catalog (`data.yml`, `run.sh`, logos).

---

## Current status

This section summarizes what the code in `src/` and `web/` actually does today. It is a skeleton, not a finished product.

### Implemented today

- **Server shell & web UI** — Rust binary with an Axum 0.8 router exposing **54 API routes** under `/{entrance}/api/v1` (`src/http.rs`) and a React SPA served from assets embedded with `rust-embed`. Security entrance path, same-origin checks for browser requests, basic security headers, optional panel TLS (rustls; 20-year self-signed or uploaded PEM; restart required) and optional bound-domain access.
- **Authentication & role-aware UI** — Argon2id password hashes; opaque session cookies (HttpOnly, SameSite=Strict, 7 days; SHA-256 hash stored); per-IP login throttling; TOTP enrollment/QR, enable and disable; password change and CLI reset; member records with `admin` / `operator` / `viewer` roles; revocable `read` / `admin` bearer API tokens. Admin-only checks protect administrative routes, task output and global UI-state writes (dashboard memo, App Store preferences/order). The SPA mirrors this: non-admin sessions get admin-only navigation and command-palette entries hidden, route gates for admin pages, read-only Dashboard memo / monitor thresholds / websites, and a General + Account-only Settings view (own password and TOTP only). `operator` and `viewer` currently have the same permissions (panel-wide read APIs plus their own account controls); per-site/per-node authorization is **not** implemented.
- **Monitoring** — 5-second in-memory telemetry (CPU, memory/swap, load, disks, network, top processes) with 15m/1h/6h/24h history ranges, persisted CPU/memory/disk alert thresholds and alert events, host/process snapshots, dashboard summary/memo and admin process termination on non-dev Linux. Samples reset on restart; disk read/write series are always 0; there are no notifications.
- **Apps and adoption** — Installed instances prefer verified local bundles. The catalog supplies available upgrades. Adoption checks the systemd unit, binary and configuration paths and exposes service controls only. Detaching removes management records and grants while leaving the service and its files in place. Legacy records without a clear adoption marker keep their previous classification.
- **Websites and runtimes** — System and standalone Nginx support static sites, reverse proxies, PHP-FPM, certificates and access controls. Site saves check the revision. Manual configuration survives toggles and reapplication, with confirmation before regeneration. Link an existing MySQL or PostgreSQL profile and database to open its backup form from the website list. Linking leaves application code and passwords unchanged.
- **File manager** — Administrators can browse, edit, upload, download and archive local files. The editor uses revision checks. Remote editing covers managed site directories, folder and file creation, UTF-8 text edits and recovery of the previous revision. Remote files are limited to 512 KiB and must be regular files with a single link.
- **Tasks and backups** — The task center offers cancellation while a supported process is running. Already applied system changes may remain. Eligible instance actions with recorded parameters allow up to three retries. UTC cron supports panel, directory and SQL backups. Object retention defaults to zero, keeping all copies. When enabled, only successful new backups trigger pruning for the same schedule, target, source and storage. Manual backups, incomplete uploads and protected safety copies are excluded.
- **Recovery** — Site and app archives are staged before replacement. Database imports check the dump and create a local safety copy. Failed or interrupted restores link to the safety copy in the backup list. Stop writes and verify the target before applying that copy. Panel database recovery requires stopping the panel and using the offline CLI.
- **Remote nodes** — Administrators can switch enrolled agents in the header for live metrics, systemd services, journal logs, files, port rules and Docker. Remote Compose supports create, edit, pull, up, stop, restart, down and configuration removal for projects under `<root>/docker/compose/<project>/compose.yaml`. External projects remain read-only. Update the remote agent together with the panel.
- **Agent enrollments** — Snapshots exclude agent credentials. Offline restore clears enrollments by default. Only use `--keep-agents` if the restored administrators should manage the current nodes. It retains verified live bindings whose ID, name, host, endpoint and creation time match the snapshot. It requires the original machine’s `panel/cert/agent-storage.key`.
- **Terminals** — Linux host and container terminals use a PTY and require an administrator browser session. Remote terminals default to off. To enable them, add `--allow-terminal` to the remote `armilore agent` command and restart that agent. This gives enrolled administrators shell access with the system privileges of the agent. The panel uses mutual TLS and periodically checks the session and enrollment. Sessions close after 30 minutes without input.
- **MCP** — Enable/disable toggle, key CRUD and a static tool list only.
- **Frontend & i18n** — React SPA with navigation for the areas above, built on shadcn/ui and Tailwind CSS v4 design tokens. It has a light/dark theme, accent presets, a locale switch and lazy-loaded pages. UI text lives in zh-CN / zh-TW / en namespace files, and `tsc` rejects missing keys or locales that drift apart. Destructive actions ask for confirmation (deleting a website or member requires typing its name), copying falls back when the browser has no Clipboard API, and a 401 sends you back to the login page and then to the page you were on.

### Not implemented yet / known gaps

- **Tests, CI and delivery** — No CI workflow and no integration/UI tests. There are **14 Rust unit tests**, covering App Store action parameter validation (`src/catalog/actions.rs`), Nginx site validation/rendering (`src/sites/nginx.rs`) and schema migrations (`src/db/migrations.rs`). This repository produces no release artifacts; there is no installer, systemd unit or self-update.
- **Website and HTTPS validation** — Check Nginx includes, credential file permissions, PHP-FPM sockets and ACME issuance and renewal on each target distribution. Manual rollback restores Nginx text only. Manage site files, databases and certificates separately.
- **Remote operations** — The default `armilore agent --root` is `/opt/armilore`. Remote edits are confined to `<root>/sites/`. UFW, firewalld and iptables port rules are tracked in a separate agent ledger. Management ports are protected. External rules remain read-only. Monitoring history and alert settings are local.
- **Recovery limits** — Stop application writes before restoring. Directory copies do not provide consistent snapshots of separately mounted volumes. Individual databases must already exist. PostgreSQL cluster imports can conflict with existing databases or roles. Prefer named database backups. MySQL and cross-database imports can leave partial changes. Cloud retrieval needs the original ledger and target configuration. Object copies require manual cleanup.
- **Package validation** — The local bundle digest identifies saved content. Verify installation, upgrades and adoption on each target distribution. Service adoption requires a verifiable systemd unit.
- **MCP** — No RPC: the advertised `/api/v1/mcp/rpc` endpoint is not routed, and there is no MCP-key authentication, tool execution or invocation logging (`mcp_logs` is never written).
- **Interrupted connections** — Select the node again after re-enrollment. Compose operations appear in the task center. Check project state on the remote host before retrying an interrupted operation.
- **Authorization** — Fine-grained member permissions are missing: per-site and per-node assignments are not enforced, and `operator` / `viewer` share the same permissions. `read` tokens act as a viewer and can still read panel-wide data (overview, monitoring, apps, websites, certificates).
- **Secrets** — Agent tokens and client keys are encrypted with a local key. Database and storage profile secrets can remain in SQLite. Restrict access to backup directories and snapshots.

---

## Roadmap

The following is the intended product surface. **None of it should be read as implemented** unless listed under [Current status](#current-status). Order and scope are indicative.

| Area | Intended direction |
| --- | --- |
| App Store | Complete the install / uninstall / upgrade loop (validated actions and parameters, persistent state, logs); later catalog signing, updates, multi-deployment and Compose packages. |
| Websites & HTTPS | Extend the Nginx config-apply loop to Caddy/system Nginx and PHP-FPM sites; add ACME HTTP-01/DNS-01 issuance, renewal and site certificate binding. |
| Runtimes, databases, containers | Runtime and service management (PHP, Node.js, Python, Go); PostgreSQL/MySQL/Redis operations and backups; Docker and Compose stacks. |
| Files & terminal | Remote file transfers, longer revision history and terminal session management. |
| Schedules & backups | Restore workflows; panel, file, application and database backups; offsite copies and retention. |
| Logs, firewall, nodes | Cross-node metrics history, alerts and per-node operations permissions. |
| Access & automation | Fine-grained member/site/node permissions, token lifecycle, MCP over Streamable HTTP with audit history. |
| Delivery | Linux installer, systemd unit, upgrade path, release builds, CI and automated tests. |

---

## Development

### Prerequisites

- Linux is required to exercise full-host features. Windows can run the dev server for UI/API work with reduced host access.
- Rust 1.95 or newer, Node.js 26 LTS and pnpm 12 (`web/package.json` names the pnpm version).

### Build and run (dev mode)

```bash
# 1. Build the frontend first: rust-embed embeds web/dist at compile time.
pnpm --dir web install
pnpm --dir web build

# 2. Start the backend.
cargo run -- serve --dev --catalog ../armilore-appstore/apps
```

For frontend work with hot reload, keep the dev server above running and also start `pnpm --dir web dev`, then open <http://127.0.0.1:5173/armilore/>. Vite proxies `/armilore/api` to the backend.

Open <http://127.0.0.1:18080/armilore/> and sign in with **`admin` / `armilore-dev-pass`**.

- `--dev` forces plain HTTP, sets the entrance to `armilore`, binds only `127.0.0.1:18080` (a non-loopback listen address is refused), and stores state in `.armilore-dev/` relative to the current directory. These are fixed development credentials: do not expose them beyond loopback or reuse them in production.
- `--catalog` is resolved relative to the current directory. If the sibling `../armilore-appstore/apps` checkout is absent, the App Store simply lists no packages.
- The SPA is embedded at compile time. After changing anything under `web/`, run `pnpm --dir web build` again and rebuild the Rust binary. `cargo check` also needs `web/dist/` to exist.
- The CLI currently offers `serve`, `version`, `status`, `reset-entrance` and `reset-password`; run `cargo run -- --help` for flags.

### Checks

There is no CI yet. Run these before committing:

```bash
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test

pnpm --dir web lint          # oxlint
pnpm --dir web format:check  # Prettier with Tailwind class sorting
pnpm --dir web build         # tsc -b + vite build
```

There is no supported installer, systemd unit, release build or upgrade command yet. Frontend conventions (structure, tokens, components, i18n) are in [web/README.md](web/README.md).

---

## Architecture

| Layer | Current implementation |
| --- | --- |
| Backend | Rust (edition 2024), Tokio, Axum 0.8, tower-http, clap |
| Storage | SQLite through bundled `rusqlite` (WAL, foreign keys); JSON panel config; SQLite backups via `VACUUM INTO` |
| Auth & TLS | `argon2`, TOTP through `totp-rs`, SHA-256-hashed opaque sessions/API tokens, `rustls` + `rcgen` |
| Frontend | React 19, TypeScript, React Router 7, Vite 6, Tailwind CSS v4, shadcn/ui (new-york, Radix UI), ECharts, xterm.js; oxlint and Prettier |
| Delivery | `rust-embed` embeds `web/dist`; one binary serves the SPA at `/{entrance}/` and the API at `/{entrance}/api/v1` |

```text
armilore/
├── src/
│   ├── main.rs, cli.rs  # entry point and CLI commands
│   ├── server.rs        # `serve`: bootstrap, admin seeding, HTTP/HTTPS listeners
│   ├── http.rs          # Axum router
│   ├── http/            # middleware (entrance, origin, bind domain, headers), auth
│   │                    #   extractors, error envelope, SPA serving, handlers/ per domain
│   ├── catalog.rs       # data.yml catalog, preferences and app state
│   ├── catalog/         # action parameter validation, `run.sh` task runner
│   ├── sites.rs, sites/ # Nginx site validation/rendering and transactional apply
│   ├── db.rs, db/       # SQLite handle, settings, audit log, versioned migrations
│   ├── auth.rs          # Argon2id, sessions, API tokens
│   ├── files.rs         # file manager paths, revisions and recovery copies
│   ├── jobs.rs          # cron parser, scheduler, SQLite backup and verify
│   ├── telemetry.rs     # sysinfo sampling and threshold alerts
│   └── tls.rs           # panel certificates
├── web/                 # React frontend (see web/README.md); `pnpm --dir web build` → web/dist
├── docs/research/       # notes from studying 1Panel and AcePanel, and the resulting backlog
├── Cargo.toml
└── README.md / README_zh.md
```

- **Data root** — `/opt/armilore` by default on Linux, overridable with `--root`; `--dev` uses `.armilore-dev/` in the current directory. Current paths include `panel/conf/panel.json`, `panel/data/armilore.db`, `panel/data/recovery/`, `panel/cert/`, `backup/`, `sites/` and `apps/catalog/` (the default catalog location). Startup also creates `panel/conf`, `panel/data`, `panel/cert`, `panel/logs`, `panel/tmp`, `apps/`, `docker/`, `sites/` and `backup/`.
- **First non-dev start** — generates a random administrator username and password and writes them to `panel/conf/initial-login.txt`; a password change removes that file. `--dev` seeds the fixed credentials above instead.
- **Schema migrations** — `schema_migrations` records applied versions; migrations are append-only (see `src/db/migrations.rs`).
- **No migration from the Go version** — the SQLite schema, data directory layout and API differ from the earlier implementation. Do not point an old Go installation at this binary.
- **Reference study** — [docs/research](docs/research/README.md) records what was learned from 1Panel and AcePanel, what was adopted, what was rejected, and the prioritized backlog.

---

## License

[MIT License](LICENSE) · Copyright © 2026 Rowan Chen.

[armilore-appstore](https://github.com/rowanchen-com/armilore-appstore) supplies manifests, build recipes and lifecycle scripts. Nginx and PHP default to a local source build. [armilore-packages](https://github.com/rowanchen-com/armilore-packages) provides optional prebuilt releases. Database installation uses source builds, preferred prebuilt releases or upstream archives according to the engine.
