<p align="center">
  <a href="https://github.com/rowanchen-com/armilore">
    <img src=".github/assets/armilore.png" alt="Armilore" width="84" />
  </a>
</p>

<h1 align="center">Armilore</h1>

<p align="center">
  <strong>自托管 Linux 服务器运维面板 —— 正在以 Rust 与 React 重写。</strong><br />
  <sub>早期 MVP · 尚不可用于生产</sub>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/github/license/rowanchen-com/armilore?color=2563eb&style=flat-square" alt="许可证：MIT" /></a>
  <img src="https://img.shields.io/badge/status-early%20MVP-f59e0b?style=flat-square" alt="状态：早期 MVP" />
  <img src="https://img.shields.io/badge/platform-Linux-475569?style=flat-square" alt="平台：Linux" />
</p>

<p align="center">
  <a href="README.md"><img alt="English" src="https://img.shields.io/badge/English-e2e8f0?style=for-the-badge" /></a>
  <a href="README_zh.md"><img alt="简体中文" src="https://img.shields.io/badge/简体中文-2563eb?style=for-the-badge" /></a>
</p>

---

## 简介

**Armilore** 是一款开源的、自托管的 Linux 服务器运维面板。本仓库**正在重写**：后端为 Rust（Axum、rusqlite、rust-embed），前端为 React 19 + TypeScript + Tailwind CSS v4。项目处于**早期 MVP**：目前只实现了产品的一小部分，API 与存储结构仍可能变化，**尚不可用于生产环境**。

> **旧版 Go + Vue 3 说明已经过时。** 此前的 README 描述的是单 Go 二进制、Vue 3 界面、ACME/lego、Nginx 驱动、防火墙管理、完整备份恢复、MCP RPC 等能力；这些在当前代码中并未实现，请以[当前状态](#当前状态)为准。本仓库的代码才是事实依据。

长期目标仍是一个自托管的单一运维面板，覆盖应用商店、网站与 HTTPS、运行时、数据库与容器、文件、终端、计划任务、备份、日志、防火墙、节点、成员与令牌、MCP 等模块。这些均属于**路线图**，不是已实现清单。应用包维护在独立的 [armilore-appstore](https://github.com/rowanchen-com/armilore-appstore) 商店仓库（`data.yml`、`run.sh`、logo）。

---

## 当前状态

本节仅总结 `src/` 与 `web/` 当前代码的实际行为。它仍是一个骨架，而非完成品。

### 当前已实现

- **服务壳与 Web 界面** — Rust 二进制通过 Axum 0.8 路由在 `/{entrance}/api/v1` 下注册 **54 个 API 路由**（`src/http.rs`）；React SPA 由 `rust-embed` 嵌入二进制后提供。包含安全入口路径、浏览器请求的 Origin 校验、基础安全响应头、可选面板 TLS（rustls；20 年自签或上传 PEM；重启生效）以及可选的绑定域名访问限制。
- **认证与按角色区分的界面** — Argon2id 口令哈希；不透明会话 Cookie（HttpOnly、SameSite=Strict、7 天；库内只存 SHA-256 摘要）；按 IP 的登录限速；TOTP 二维码注册、启用、停用；修改密码与 CLI 重置密码；带 `admin` / `operator` / `viewer` 角色的成员记录；可吊销的 `read` / `admin` Bearer API 令牌。管理员校验保护管理类路由、任务输出以及全局界面状态写入（Dashboard 备忘录、应用商店首页/排序）。SPA 也做了对应处理：非管理员隐藏仅管理员可见的导航与命令面板入口，管理页有路由门禁，Dashboard 备忘录、监控阈值、网站写入均为只读，设置页只保留 General 与自己的 Account（密码/TOTP）。`operator` 与 `viewer` 目前权限相同（可读全局面板接口并管理自己的账户）；**尚未实现**按站点/节点授权。
- **监控** — 每 5 秒将 CPU、内存/交换、负载、磁盘、网络、进程快照保存在内存；支持 15m/1h/6h/24h 历史区间；CPU/内存/磁盘阈值规则与告警事件持久化；主机/进程快照、Dashboard 汇总/备忘录、管理员结束进程（仅非 dev 的 Linux）。采样重启即清空；磁盘读写序列恒为 0；没有通知。
- **应用商店安装闭环（MVP）** — 读取本地 `<catalog>/<id>/data.yml` 清单与 logo，列出应用及其动作，解析有类型的 `action.fields`（`text`、`password`、`select`、`multiple`、`directory`），并持久化每应用的首页/排序偏好。管理员 `POST /tasks/run` 会解析包与声明的动作，校验请求（未知包/动作、路径穿越、未知字段）以及 `params`（必填、整串锚定的 `pattern`、`options` 及 `catalog/versions` choices）。Linux 下以 `bash run.sh <action>` 执行，向非敏感字段传入 `ARG_*` 环境变量、密码经 stdin 传入，并带超时、输出截断与同一 package 的并发任务拒绝。`install` / `upgrade` / `uninstall` 成功后会更新 `app_states` 中的持久化状态；dev/Windows 模拟成功。`GET /tasks/{id}` 提供轻量状态轮询。未实现签名、依赖解析、Compose 包、非版本类动态 `choices` 或目录更新。
- **网站（独立 Nginx 配置应用，MVP）** — SQLite 保存网站记录及每站应用状态。静态/反向代理站点会生成经过校验的托管 Nginx 配置，原子写入 `<root>/server/nginx/conf/sites-available/armilore-<id>.conf`，并通过 `sites-enabled` 启用；站点根目录限制在 `<root>/sites/` 内。新建/切换启用状态会自动应用；`POST /websites/{id}/apply` 可重试；删除会清理配置。非 dev 的 Linux 上，应用要求托管的独立 Nginx 已安装（`server/nginx/sbin/nginx` 与 `conf/nginx.conf`）且 master 正在运行，才能执行 `nginx -t` / `-s reload`；失败时回滚上一版配置与启用链接，删除失败会给该站点留下可重试的错误状态。dev/Windows 只写文件并模拟 test/reload。每站 `apply_status` / `apply_error` 持久化并显示在界面。证书仍仅为 SQLite 记录、20 年自签与手动 PEM 导入。尚未实现 Caddy/系统 Nginx 驱动、HTTPS/ACME、站点证书绑定、PHP-FPM 站点类型或站点编辑 UI；真实 Linux 上的 `nginx -t`/reload 尚未端到端验证。
- **文件管理（仅管理员）** — 浏览、读取、新建文件/目录、保存、重命名、删除及恢复回收副本；SHA-256 版本校验；2 MiB UTF-8 文本上限；路径/符号链接校验；回收副本位于 `panel/data/recovery`。非 dev 的 Linux 以 `/`（整台主机）为根；dev/Windows 下限制在 `<root>/sites/`。不支持上传、下载、压缩包或递归搜索。
- **计划任务与备份** — 5 段 UTC Cron，动作仅 `backup` 与 `verify`，支持手动执行；备份任务可按数量保留；通过 `VACUUM INTO` 生成 SQLite 快照，带 SHA-256 摘要与完整性校验；任务中心可看输出。**不能恢复**。
- **主机只读视图与记录（仅管理员）** — 只读 Docker 容器列表（`docker ps -a`）；只读防火墙快照（UFW/firewalld/iptables/ip6tables/nft，解析 iptables/ip6tables 的 `-A INPUT` 规则）；主机节点清单（增/列/删）；数据库连接配置（保存/列出/删除；密码明文存储）；操作审计日志（最新 120 条）。
- **终端** — 仅管理员可用；非 dev 的 Linux 下通过 WebSocket + xterm.js 以管道运行 `bash -i`。
- **MCP** — 只有启用/停用开关、密钥 CRUD 和静态工具列表。
- **前端与 i18n** — React SPA 按上述模块组织导航，基于 shadcn/ui 与 Tailwind CSS v4 设计令牌。支持明暗主题、强调色、语言切换和按页懒加载。界面文案全部放在 zh-CN / zh-TW / en 的命名空间文件里；缺少 key 或三种语言不一致时，`tsc` 会报错。删除类操作需要确认（删除网站或成员时要输入其名称）；浏览器没有 Clipboard API 时，复制会改用备用方式；遇到 401 会跳回登录页，登录后再回到原页面。

### 尚未实现 / 已知缺口

- **测试、CI 与交付** — 没有 CI 工作流，也没有集成/界面测试。有 **14 个 Rust 单元测试**，覆盖应用商店动作参数校验（`src/catalog/actions.rs`）、Nginx 站点校验/渲染（`src/sites/nginx.rs`）与表结构迁移（`src/db/migrations.rs`）。本仓库不产出发布产物；没有安装器、systemd 单元或自动升级。
- **网站与 HTTPS 的后续范围** — 没有 HTTPS/ACME（HTTP-01/DNS-01）、续签或站点证书绑定；没有 Caddy/系统 Nginx 驱动、PHP-FPM 站点类型或站点编辑 UI。应用只针对独立 Nginx 布局，且 `nginx -t`/reload 路径尚未在真实 Linux 安装上测试。
- **主机操作** — 防火墙只读（不能编辑规则、回滚或启动恢复）；容器只能查看（无启停、exec、Compose）；运行环境页只是应用商店的筛选列表，数据库页只保存连接配置：不能连接数据库、查询或导出；节点只是清单记录（无 agent、SSH、远程指标或节点令牌）；没有 journald/SSH/访问日志、CSV 导出或告警通知。
- **备份** — 只有 SQLite 快照；没有恢复流程，也没有文件、站点、应用或数据库备份、异地副本或其他保留策略。
- **应用商店闭环之外** — 没有签名校验、依赖/兼容性检查、目录更新机制、Docker Compose 或多部署包。真实 Linux 上 `run.sh` 的安装/升级/卸载路径尚未端到端验证；只有 dev 模式冒烟测试与单元测试。
- **MCP** — 没有 RPC：所宣称的 `/api/v1/mcp/rpc` 路由不存在；没有 MCP 密钥认证、工具调用或调用记录（`mcp_logs` 从未写入）。
- **终端** — 基于管道而非 PTY：不能调整大小、没有作业控制，不能运行全屏程序；仅限非 dev 的 Linux 管理员，dev 下拒绝使用。
- **授权** — 缺少成员细粒度授权：未强制站点/节点分配；`operator` / `viewer` 权限相同。`read` 令牌相当于 viewer，仍能读取全局面板数据（概览、监控、应用、网站、证书）。
- **密钥与生产加固** — 数据库连接配置的密码在 SQLite 中明文存储；没有静态密钥加密，也没有生产安全评审。固定的开发凭据只能在本机回环使用，绝不可对外暴露。

---

## 路线图

以下为规划中的产品范围；除非已在[当前状态](#当前状态)中列出，否则**均不应视为已实现**。顺序与范围都仅供参考。

| 模块 | 计划方向 |
| --- | --- |
| 应用商店 | 完成安装 / 卸载 / 升级闭环（动作与参数校验、持久化状态、日志）；之后再考虑目录签名、更新、多部署与 Compose 包。 |
| 网站与 HTTPS | 把 Nginx 配置应用闭环扩展到 Caddy/系统 Nginx 与 PHP-FPM 站点；加入 ACME HTTP-01/DNS-01 签发、续签与站点证书绑定。 |
| 运行时、数据库、容器 | 运行时与服务管理（PHP、Node.js、Python、Go）；PostgreSQL/MySQL/Redis 操作与备份；Docker 与 Compose 栈。 |
| 文件与终端 | 上传/下载与压缩包支持；带 resize 与作业控制的真正 PTY 终端。 |
| 计划任务与备份 | 恢复流程；面板、文件、应用与数据库备份；异地副本与保留策略。 |
| 日志、防火墙、节点 | 主机、SSH 与网站日志；可管理的防火墙规则（确认失败回滚）；多节点监控与 agent。 |
| 访问控制与自动化 | 成员/站点/节点细粒度权限、令牌生命周期、基于 Streamable HTTP 的 MCP 与调用审计。 |
| 交付 | Linux 安装器、systemd 单元、升级路径、发布构建、CI 与自动化测试。 |

---

## 开发

### 前置条件

- 要体验完整主机能力需要 Linux。Windows 可以运行 dev 服务做界面/API 开发，但主机能力受限。
- Rust 1.89 或更新（锁定依赖要求的最低版本，已写入 `rust-version`）、Node.js 与 pnpm（版本见 `web/package.json`）。

### 构建并运行（dev 模式）

```bash
# 1. 先构建前端：rust-embed 在编译期嵌入 web/dist。
pnpm --dir web install
pnpm --dir web build

# 2. 启动后端。
cargo run -- serve --dev --catalog ../armilore-appstore/apps
```

前端开发需要热更新时，保持上面的后端运行，再执行 `pnpm --dir web dev`，打开 <http://127.0.0.1:5173/armilore/>；Vite 会把 `/armilore/api` 代理到后端。

打开 <http://127.0.0.1:18080/armilore/>，用 **`admin` / `armilore-dev-pass`** 登录。

- `--dev` 强制使用 HTTP，将入口固定为 `armilore`，只监听 `127.0.0.1:18080`（非回环监听地址会被拒绝），状态保存在当前目录下的 `.armilore-dev/`。这是固定的开发凭据：不要暴露到回环之外，也不要用于生产。
- `--catalog` 相对当前工作目录解析。如果相邻的 `../armilore-appstore/apps` 检出不存在，应用商店只会显示为空。
- SPA 在编译期嵌入。修改 `web/` 后需重新执行 `pnpm --dir web build` 并重新构建 Rust 二进制；`cargo check` 也要求 `web/dist/` 已存在。
- 当前 CLI 提供 `serve`、`version`、`status`、`reset-entrance`、`reset-password`；参数见 `cargo run -- --help`。

### 检查

仓库还没有 CI，提交前请运行：

```bash
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test

pnpm --dir web lint          # oxlint
pnpm --dir web format:check  # Prettier（含 Tailwind 类名排序）
pnpm --dir web build         # tsc -b + vite build
```

目前没有受支持的安装器、systemd 单元、发布构建或升级命令。前端约定（目录结构、设计令牌、组件、i18n）见 [web/README.md](web/README.md)。

---

## 架构

| 层 | 当前实现 |
| --- | --- |
| 后端 | Rust（edition 2024）、Tokio、Axum 0.8、tower-http、clap |
| 存储 | 通过内置 `rusqlite` 使用 SQLite（WAL、外键）；JSON 面板配置；`VACUUM INTO` 生成 SQLite 备份 |
| 认证与 TLS | `argon2`、基于 `totp-rs` 的 TOTP、SHA-256 摘要存储的不透明会话/API 令牌、`rustls` + `rcgen` |
| 前端 | React 19、TypeScript、React Router 7、Vite 6、Tailwind CSS v4、shadcn/ui（new-york，Radix UI）、ECharts、xterm.js；oxlint 与 Prettier |
| 交付形态 | `rust-embed` 嵌入 `web/dist`；单个二进制在 `/{entrance}/` 提供 SPA，在 `/{entrance}/api/v1` 提供 API |

```text
armilore/
├── src/
│   ├── main.rs, cli.rs  # 入口与 CLI 命令
│   ├── server.rs        # `serve`：启动装配、管理员初始化、HTTP/HTTPS 监听
│   ├── http.rs          # Axum 路由表
│   ├── http/            # 中间件（入口、Origin、绑定域名、安全头）、鉴权提取器、
│   │                    #   错误响应、SPA 服务、按领域划分的 handlers/
│   ├── catalog.rs       # data.yml 目录、偏好与应用状态
│   ├── catalog/         # 动作参数校验、`run.sh` 任务执行
│   ├── sites.rs, sites/ # Nginx 站点校验/渲染与事务式应用
│   ├── db.rs, db/       # SQLite 连接、设置、审计日志、版本化迁移
│   ├── auth.rs          # Argon2id、会话、API 令牌
│   ├── files.rs         # 文件管理的路径、版本校验与回收副本
│   ├── jobs.rs          # Cron 解析、调度器、SQLite 备份与校验
│   ├── telemetry.rs     # sysinfo 采样与阈值告警
│   └── tls.rs           # 面板证书
├── web/                 # React 前端（约定见 web/README.md）；`pnpm --dir web build` → web/dist
├── docs/research/       # 研究 1Panel 与 AcePanel 的笔记及据此整理的待办
├── Cargo.toml
└── README.md / README_zh.md
```

- **数据根目录** — Linux 下默认 `/opt/armilore`，可用 `--root` 覆盖；`--dev` 使用当前目录的 `.armilore-dev/`。当前使用的路径包括 `panel/conf/panel.json`、`panel/data/armilore.db`、`panel/data/recovery/`、`panel/cert/`、`backup/`、`sites/` 和 `apps/catalog/`（默认应用目录）。启动时也会创建 `panel/conf`、`panel/data`、`panel/cert`、`panel/logs`、`panel/tmp`、`apps/`、`docker/`、`sites/` 和 `backup/`。
- **首次非 dev 启动** — 随机生成管理员用户名与密码，写入 `panel/conf/initial-login.txt`；修改密码后该文件会被删除。`--dev` 则写入上文的固定凭据。
- **表结构迁移** — `schema_migrations` 记录已执行的版本；迁移只追加、不修改（见 `src/db/migrations.rs`）。
- **不从 Go 版迁移** — SQLite 表结构、数据目录布局与 API 均与此前实现不同。不要把旧的 Go 安装目录指向本二进制。
- **参考研究** — [docs/research](docs/research/README.md) 记录了从 1Panel、AcePanel 学到的内容、采纳与不采纳的做法，以及排好优先级的待办。

---

## 开源协议

[MIT License](LICENSE) · Copyright © 2026 Rowan Chen.

应用商店目录单独维护在 [armilore-appstore](https://github.com/rowanchen-com/armilore-appstore)。
