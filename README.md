<p align="center">
  <a href="https://github.com/rowanchen-com/armilore">
    <img src=".github/assets/armilore.png" alt="Armilore" width="84" />
  </a>
</p>

<h1 align="center">Armilore</h1>

<p align="center">
  <strong>A self-hosted Linux server panel built with Rust and React.</strong>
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

**Armilore** is an open-source Linux server panel. The Rust binary embeds the React interface and serves the API. APIs and storage layouts may change during early development. Validate deployments away from production data.

This repository contains the panel, installer and Linux release workflow. [armilore-appstore](https://github.com/rowanchen-com/armilore-appstore) maintains manifests, defaults, lifecycle scripts and build recipes. [armilore-packages](https://github.com/rowanchen-com/armilore-packages) uses the same recipes to publish optional Linux binaries.

Nginx and PHP default to local source builds. Database installation uses source builds, prebuilt packages or upstream archives, depending on the engine.

---

## Current status

See the [API routes](src/http.rs) and [web application](web/src/app.tsx) for the available operations.

### Implemented today

- **API and web interface** — Axum serves the API under `/{entrance}/api/v1` and the embedded SPA under `/{entrance}/`. The panel supports origin checks, security headers, optional HTTPS and domain restrictions.
- **Authentication & role-aware UI** — Argon2id password hashes; opaque session cookies (HttpOnly, SameSite=Strict, 7 days; SHA-256 hash stored); per-IP login throttling; TOTP enrollment/QR, enable and disable; password change and CLI reset; member records with `admin` / `operator` / `viewer` roles; revocable `read` / `admin` bearer API tokens. Admin-only checks protect administrative routes, task output and global UI-state writes (dashboard memo, App Store preferences/order). The SPA mirrors this: non-admin sessions get admin-only navigation and command-palette entries hidden, route gates for admin pages, read-only Dashboard memo / monitor thresholds / websites, and a General + Account-only Settings view (own password and TOTP only). `operator` and `viewer` currently have the same permissions (panel-wide read APIs plus their own account controls); per-site/per-node authorization is **not** implemented.
- **Monitoring** — The panel samples host metrics every five seconds, aggregates longer ranges up to 30 days and records threshold alerts. It tracks CPU, memory, swap, load, disk usage and I/O, network traffic and processes.
- **Apps and adoption** — Installed instances prefer verified local bundles. The catalog supplies available upgrades. Adoption checks the systemd unit, binary and configuration paths and exposes service controls only. Detaching removes management records and grants while leaving the service and its files in place. Legacy records without a clear adoption marker keep their previous classification.
- **Websites and runtimes** — System and standalone Nginx support static sites, reverse proxies, PHP-FPM, certificates and access controls. Site saves check the revision. Manual configuration survives toggles and reapplication, with confirmation before regeneration. Link an existing MySQL or PostgreSQL profile and database to open its backup form from the website list. Linking leaves application code and passwords unchanged.
- **File manager** — Administrators can browse, edit, upload, download and archive local files. The editor uses revision checks. Remote editing covers managed site directories, folder and file creation, UTF-8 text edits and recovery of the previous revision. Remote files are limited to 512 KiB and must be regular files with a single link.
- **Tasks and backups** — The task center offers cancellation while a supported process is running. Already applied system changes may remain. Eligible instance actions with recorded parameters allow up to three retries. UTC cron supports panel, directory and SQL backups. Object retention defaults to zero, keeping all copies. When enabled, only successful new backups trigger pruning for the same schedule, target, source and storage. Manual backups, incomplete uploads and protected safety copies are excluded.
- **Recovery** — Site and app archives are staged before replacement. Database imports check the dump and create a local safety copy. Failed or interrupted restores link to the safety copy in the backup list. Stop writes and verify the target before applying that copy. Panel database recovery requires stopping the panel and using the offline CLI.
- **Remote nodes** — Administrators can switch enrolled agents in the header for live metrics, systemd services, journal logs, files, port rules and Docker. Remote Compose supports create, edit, pull, up, stop, restart, down and configuration removal for projects under `<root>/docker/compose/<project>/compose.yaml`. External projects remain read-only. Update the remote agent together with the panel.
- **Agent enrollments** — Snapshots exclude agent credentials. Offline restore clears enrollments by default. Only use `--keep-agents` if the restored administrators should manage the current nodes. It retains verified live bindings whose ID, name, host, endpoint and creation time match the snapshot. It requires the original machine’s `panel/cert/agent-storage.key`.
- **Terminals** — Linux host and container terminals use a PTY and require an administrator browser session. Remote terminals default to off. To enable them, add `--allow-terminal` to the remote `armilore agent` command and restart that agent. This gives enrolled administrators shell access with the system privileges of the agent. The panel uses mutual TLS and periodically checks the session and enrollment. Sessions close after 30 minutes without input.
- **MCP** — `POST /{entrance}/api/v1/mcp/rpc` supports initialization, ping, listing tools and calling authorized tools. The [RPC handler](src/http/handlers/mcp/rpc.rs) verifies MCP keys and records calls.
- **Frontend and localization** — The UI supports light and dark themes, accent colors, lazy-loaded pages and five locales (`zh-CN`, `zh-TW`, `en`, `ru`, `vi`). TypeScript checks message keys against Simplified Chinese.

### Validation and known limitations

- **Delivery** — [Release](.github/workflows/release.yml) calls [Build](.github/workflows/build.yml), which runs [CI](.github/workflows/ci.yml) before compiling both Linux binaries with the same embedded UI. CI cannot verify every distribution or application upgrade.
- **Website and HTTPS validation** — Check Nginx includes, credential file permissions, PHP-FPM sockets and ACME issuance and renewal on each target distribution. Manual rollback restores Nginx text only. Manage site files, databases and certificates separately.
- **Remote operations** — The default `armilore agent --root` is `/opt/armilore`. Remote edits are confined to `<root>/sites/`. UFW, firewalld and iptables port rules are tracked in a separate agent ledger. Management ports are protected. External rules remain read-only. Monitoring history and alert settings are local.
- **Recovery limits** — Stop application writes before restoring. Directory copies do not provide consistent snapshots of separately mounted volumes. Individual databases must already exist. PostgreSQL cluster imports can conflict with existing databases or roles. Prefer named database backups. MySQL and cross-database imports can leave partial changes. Cloud retrieval needs the original ledger and target configuration. Object copies require manual cleanup.
- **Package validation** — The local bundle digest identifies saved content. Verify installation, upgrades and adoption on each target distribution. Service adoption requires a verifiable systemd unit.
- **Interrupted connections** — Select the node again after re-enrollment. Compose operations appear in the task center. Check project state on the remote host before retrying an interrupted operation.
- **Authorization** — Fine-grained member permissions are missing: per-site and per-node assignments are not enforced, and `operator` / `viewer` share the same permissions. `read` tokens act as a viewer and can still read panel-wide data (overview, monitoring, apps, websites, certificates).
- **Secrets** — Agent tokens and client keys are encrypted with a local key. Database and storage profile secrets can remain in SQLite. Restrict access to backup directories and snapshots.

---

## Roadmap

The following areas need further development and validation. See [Current status](#current-status) for existing capabilities.

| Area | Intended direction |
| --- | --- |
| App Store | Validate upgrades, rollback and catalog signing across deployment modes. |
| Websites & HTTPS | Expand web server support and verify certificate renewal across distributions. |
| Runtimes, databases, containers | Broaden runtime options and verify major database upgrades and Compose recovery. |
| Files & terminal | Remote file transfers, longer revision history and terminal session management. |
| Schedules & backups | Exercise scheduled backups and recovery across storage providers. |
| Logs, firewall, nodes | Cross-node metrics history, alerts and per-node operations permissions. |
| Access & automation | Refine member permissions and expand MCP audit coverage. |
| Delivery | Verify installation, upgrades and recovery across Linux distributions. |

---

## Development

### Prerequisites

- Linux is required to exercise full-host features. Windows can run the dev server for UI/API work with reduced host access.
- Rust 1.95 or newer, Node.js 26 LTS and pnpm 12 (`web/package.json` names the pnpm version).

### Build and run (dev mode)

```bash
# 1. Build the frontend first: rust-embed embeds web/dist at compile time.
pnpm --dir web install --frozen-lockfile
pnpm --dir web build

# 2. Start the backend.
cargo run --locked -- serve --dev --catalog ../armilore-appstore/apps
```

For frontend work with hot reload, keep the dev server above running and also start `pnpm --dir web dev`, then open <http://127.0.0.1:5173/armilore/>. Vite proxies `/armilore/api` to the backend.

Open <http://127.0.0.1:18080/armilore/> and sign in with **`admin` / `armilore-dev-pass`**.

- `--dev` forces plain HTTP, sets the entrance to `armilore`, binds only `127.0.0.1:18080` (a non-loopback listen address is refused), and stores state in `.armilore-dev/` relative to the current directory. These are fixed development credentials: do not expose them beyond loopback or reuse them in production.
- `--catalog` accepts the path to the catalog’s `apps/` directory. Omit it for [automatic discovery](src/config.rs).
- The SPA is embedded at compile time. After changing anything under `web/`, run `pnpm --dir web build` again and rebuild the Rust binary. `cargo check` also needs `web/dist/` to exist.
- The [CLI](src/cli.rs) includes `serve`, `agent`, `version`, `status`, `restore`, `reset-entrance` and `reset-password`. Run `cargo run --locked -- --help` for details.

### Checks

There is no CI yet. Run these before committing:

```bash
cargo fmt --check
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked

pnpm --dir web lint          # oxlint
pnpm --dir web format:check  # oxfmt
pnpm --dir web build         # tsc -b + vite build
```

[install.sh](install.sh) handles Linux installation, systemd setup, upgrades and removal. See the [frontend guide](web/README.md) for UI conventions.

### Builds and update channels

| Action | Result |
|---|---|
| Open a PR or run CI manually | Checks and tests with read-only permissions |
| Push to `main` | Run checks, build AMD64 and ARM64, then update the [Dev prerelease](https://github.com/rowanchen-com/armilore/releases/tag/dev) |
| Run Build manually | Download both architectures from Actions for 14 days without publishing |
| Push a `vX.Y.Z` tag matching Cargo or run Release from main with the stable channel and tag | Build the [stable release](https://github.com/rowanchen-com/armilore/releases/latest) and preserve existing published stable assets and tags |

The repository installer defaults to Stable on new installations. To try Dev, download the [Dev installer](https://github.com/rowanchen-com/armilore/releases/download/dev/install.sh) and run `sudo bash install.sh --channel dev`. After a successful online installation, `--upgrade` keeps the saved channel. Override with `--channel stable` or `--channel dev`. Back up data before switching to older builds. Binary rollback does not reverse schema migrations.

The version dialog and `armilore version` show the channel, build ID, commit and timestamp. The dialog contacts GitHub only on request and compares Dev build IDs or Stable version numbers. Use a current installer for channel selection. Existing copies of earlier installers lack that option.

---

## Architecture

| Layer | Current implementation |
| --- | --- |
| Backend | Rust (edition 2024), Tokio, Axum 0.8, tower-http, clap |
| Storage | SQLite through bundled `rusqlite` (WAL, foreign keys); JSON panel config; SQLite backups via `VACUUM INTO` |
| Auth & TLS | `argon2`, TOTP through `totp-rs`, SHA-256-hashed opaque sessions/API tokens, `rustls` + `rcgen` |
| Frontend | React, TypeScript, React Router, Vite, Tailwind CSS, shadcn/ui, Radix UI, Phosphor, ECharts, xterm.js, oxlint and oxfmt. See [web/package.json](web/package.json) for versions. |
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
├── install.sh           # Linux installation, upgrades and removal
├── Cargo.toml
└── README.md / README_zh.md
```

- **Data root** — Linux defaults to `/opt/armilore`. Override it with `--root`. Development mode uses `.armilore-dev/`. The [directory layout](src/config.rs) keeps configuration, data, certificates, recovery files and the synced catalog under `panel/`. Sibling directories include `server/`, `docker/`, `sites/` and `backup/`.
- **First non-dev start** — generates a random administrator username and password and writes them to `panel/conf/initial-login.txt`; a password change removes that file. `--dev` seeds the fixed credentials above instead.
- **Schema migrations** — `schema_migrations` records applied versions; migrations are append-only (see `src/db/migrations.rs`).
- **No migration from the Go version** — the SQLite schema, data directory layout and API differ from the earlier implementation. Do not point an old Go installation at this binary.

---

## License

[MIT License](LICENSE) · Copyright © 2026 Rowan Chen.
