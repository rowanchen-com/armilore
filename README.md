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

> **The old Go + Vue 3 description is obsolete.** Earlier revisions of this README described a single Go binary with a Vue 3 UI, ACME/lego, Nginx drivers, firewall management, full backup/restore, MCP RPC and much more. Those features are not implemented in the current codebase; see [Current status](#current-status). This repository's code is the source of truth.

The long-term goal is still a single, self-hostable control panel for everyday Linux server work. **Roadmap** coverage includes the App Store, websites & HTTPS, runtimes, databases & containers, files, terminal, scheduled tasks, backups, logs, firewall, nodes, members & tokens, and MCP. Application packages live in the separate [armilore-appstore](https://github.com/rowanchen-com/armilore-appstore) catalog (`data.yml`, `run.sh`, logos).

---

## Current status

This section summarizes what the code in `src/` and `web/` actually does today. It is a skeleton, not a finished product.

### Implemented today

- **Server shell & web UI** — Rust binary with an Axum 0.8 router exposing **54 API routes** under `/{entrance}/api/v1` (`src/http.rs`) and a React SPA served from assets embedded with `rust-embed`. Security entrance path, same-origin checks for browser requests, basic security headers, optional panel TLS (rustls; 20-year self-signed or uploaded PEM; restart required) and optional bound-domain access.
- **Authentication & role-aware UI** — Argon2id password hashes; opaque session cookies (HttpOnly, SameSite=Strict, 7 days; SHA-256 hash stored); per-IP login throttling; TOTP enrollment/QR, enable and disable; password change and CLI reset; member records with `admin` / `operator` / `viewer` roles; revocable `read` / `admin` bearer API tokens. Admin-only checks protect administrative routes, task output and global UI-state writes (dashboard memo, App Store preferences/order). The SPA mirrors this: non-admin sessions get admin-only navigation and command-palette entries hidden, route gates for admin pages, read-only Dashboard memo / monitor thresholds / websites, and a General + Account-only Settings view (own password and TOTP only). `operator` and `viewer` currently have the same permissions (panel-wide read APIs plus their own account controls); per-site/per-node authorization is **not** implemented.
- **Monitoring** — 5-second in-memory telemetry (CPU, memory/swap, load, disks, network, top processes) with 15m/1h/6h/24h history ranges, persisted CPU/memory/disk alert thresholds and alert events, host/process snapshots, dashboard summary/memo and admin process termination on non-dev Linux. Samples reset on restart; disk read/write series are always 0; there are no notifications.
- **App Store install loop (MVP)** — Reads local `<catalog>/<id>/data.yml` manifests and logos, lists packages and their actions, parses typed action fields (`text`, `password`, `select`, `multiple`, `directory`), and persists per-package home/order preferences. Admin `POST /tasks/run` resolves the package and declared action and validates the request (unknown package/action, path traversal, unknown field) and `params` (required fields, anchored `pattern`, `options`, plus `catalog/versions` choices). On Linux it runs `bash run.sh <action>` with `ARG_*` environment variables for non-secret fields, passwords on stdin, a timeout, output truncation and one running task per package. Successful `install` / `upgrade` / `uninstall` updates persistent state in `app_states`; dev/Windows simulates success. `GET /tasks/{id}` provides lightweight status polling. Signatures, dependency resolution, Compose packages, non-version dynamic `choices` and catalog updates are not implemented.
- **Websites (standalone Nginx config apply, MVP)** — SQLite website records plus per-site apply state. Static and reverse-proxy sites get a validated managed Nginx config written atomically to `<root>/server/nginx/conf/sites-available/armilore-<id>.conf` and enabled through `sites-enabled`; document roots are confined to `<root>/sites/`. Create/toggle auto-apply; `POST /websites/{id}/apply` retries; delete removes config. On non-dev Linux, apply requires the managed standalone Nginx install (`server/nginx/sbin/nginx` + `conf/nginx.conf`) and a running master for `nginx -t` / `-s reload`; it rolls back the previous config/link on failure, and a failed delete leaves an error status on the site for retry. Dev/Windows only writes the files and simulates test/reload. Per-site `apply_status` / `apply_error` are persisted and shown in the UI. Certificates remain SQLite records with 20-year self-signed generation and manual PEM import only. No Caddy/system Nginx driver, HTTPS/ACME, site certificate binding, PHP-FPM site type or site-edit UI yet, and real Linux `nginx -t`/reload has not been exercised end-to-end.
- **File manager (admin only)** — List, read, create, mkdir, save, rename, delete and restore recovery copies; SHA-256 revision checks; 2 MiB UTF-8 text limit; path/symlink checks; recovery copies under `panel/data/recovery`. On non-dev Linux the root is `/` (the whole host); in dev/Windows it is confined to `<root>/sites/`. No upload, download, archive or recursive search support.
- **Schedules & backups** — 5-field UTC cron schedules restricted to `backup` and `verify`, plus manual runs; per-schedule retention for backups; SQLite snapshots via `VACUUM INTO` with SHA-256 digests and integrity verification; task output in the task center. Restore is not implemented.
- **Host views & records (admin only)** — Read-only Docker container list (`docker ps -a`); read-only firewall snapshot from UFW/firewalld/iptables/ip6tables/nft (iptables/ip6tables `-A INPUT` rules parsed); host-node inventory (create/list/delete); database connection profiles (save/list/delete; passwords stored in plaintext); operation audit log (latest 120 rows).
- **Terminal** — Admin-only WebSocket + xterm.js shell running `bash -i` over pipes on non-dev Linux.
- **MCP** — Enable/disable toggle, key CRUD and a static tool list only.
- **Frontend & i18n** — React SPA with navigation for the areas above, built on shadcn/ui and Tailwind CSS v4 design tokens. It has a light/dark theme, accent presets, a locale switch and lazy-loaded pages. UI text lives in zh-CN / zh-TW / en namespace files, and `tsc` rejects missing keys or locales that drift apart. Destructive actions ask for confirmation (deleting a website or member requires typing its name), copying falls back when the browser has no Clipboard API, and a 401 sends you back to the login page and then to the page you were on.

### Not implemented yet / known gaps

- **Tests, CI and delivery** — No CI workflow and no integration/UI tests. There are **14 Rust unit tests**, covering App Store action parameter validation (`src/catalog/actions.rs`), Nginx site validation/rendering (`src/sites/nginx.rs`) and schema migrations (`src/db/migrations.rs`). This repository produces no release artifacts; there is no installer, systemd unit or self-update.
- **Websites & HTTPS beyond the MVP** — No HTTPS/ACME (HTTP-01/DNS-01), renewal or site certificate binding; no Caddy or system Nginx driver, PHP-FPM site type or site-edit UI. Apply only targets the standalone Nginx layout, and the `nginx -t`/reload path has not been tested on a real Linux installation.
- **Host operations** — Firewall is read-only (no rule edits, rollback or startup restore). Containers are display-only (no start/stop/exec/Compose). The Runtimes view is only a filtered App Store list, and the Databases view only stores connection profiles: there are no database connections, queries or dumps. Nodes are inventory rows only (no agent, SSH, remote metrics or node tokens). No journald/SSH/access logs, CSV export or alert notifications.
- **Backups** — SQLite snapshots only; there is no restore flow, and no file, site, application or database backups, remote copies or other retention policies.
- **App Store beyond the MVP loop** — No signature verification, dependency/compatibility checks, catalog update mechanism, Docker Compose or multi-deployment packages. The real Linux `run.sh` install/upgrade/uninstall path has not been verified end-to-end; only dev-mode smoke testing and the unit tests exist.
- **MCP** — No RPC: the advertised `/api/v1/mcp/rpc` endpoint is not routed, and there is no MCP-key authentication, tool execution or invocation logging (`mcp_logs` is never written).
- **Terminal** — Pipe-based, not a PTY: no resize, job control or full-screen programs; admin-only on non-dev Linux and refused in dev.
- **Authorization** — Fine-grained member permissions are missing: per-site and per-node assignments are not enforced, and `operator` / `viewer` share the same permissions. `read` tokens act as a viewer and can still read panel-wide data (overview, monitoring, apps, websites, certificates).
- **Secrets & production hardening** — Database profile passwords are stored as plaintext in SQLite; there is no secrets-at-rest encryption or production security review. The fixed dev credentials are loopback-only and must never be exposed.

---

## Roadmap

The following is the intended product surface. **None of it should be read as implemented** unless listed under [Current status](#current-status). Order and scope are indicative.

| Area | Intended direction |
| --- | --- |
| App Store | Complete the install / uninstall / upgrade loop (validated actions and parameters, persistent state, logs); later catalog signing, updates, multi-deployment and Compose packages. |
| Websites & HTTPS | Extend the Nginx config-apply loop to Caddy/system Nginx and PHP-FPM sites; add ACME HTTP-01/DNS-01 issuance, renewal and site certificate binding. |
| Runtimes, databases, containers | Runtime and service management (PHP, Node.js, Python, Go); PostgreSQL/MySQL/Redis operations and backups; Docker and Compose stacks. |
| Files & terminal | Upload/download and archive support; a real PTY terminal with resize and job control. |
| Schedules & backups | Restore workflows; panel, file, application and database backups; offsite copies and retention. |
| Logs, firewall, nodes | Host, SSH and website logs; managed firewall rules with confirmation rollback; multi-node monitoring and agents. |
| Access & automation | Fine-grained member/site/node permissions, token lifecycle, MCP over Streamable HTTP with audit history. |
| Delivery | Linux installer, systemd unit, upgrade path, release builds, CI and automated tests. |

---

## Development

### Prerequisites

- Linux is required to exercise full-host features. Windows can run the dev server for UI/API work with reduced host access.
- Rust 1.89 or newer (the minimum the locked dependencies need, declared as `rust-version`), Node.js and pnpm (`web/package.json` names the pnpm version).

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

The application catalog is maintained separately in [armilore-appstore](https://github.com/rowanchen-com/armilore-appstore).
