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

> 旧版 Go 和 Vue 3 说明已过时。下文区分已接入的操作和仍需验证的场景。

长期目标仍是一个自托管的单一运维面板，覆盖应用商店、网站与 HTTPS、运行时、数据库与容器、文件、终端、计划任务、备份、日志、防火墙、节点、成员与令牌、MCP 等模块。这些均属于**路线图**，不是已实现清单。应用包维护在独立的 [armilore-appstore](https://github.com/rowanchen-com/armilore-appstore) 商店仓库（`data.yml`、`run.sh`、logo）。

---

## 当前状态

本节仅总结 `src/` 与 `web/` 当前代码的实际行为。它仍是一个骨架，而非完成品。

### 当前已实现

- **服务壳与 Web 界面** — Rust 二进制通过 Axum 0.8 路由在 `/{entrance}/api/v1` 下注册 **54 个 API 路由**（`src/http.rs`）；React SPA 由 `rust-embed` 嵌入二进制后提供。包含安全入口路径、浏览器请求的 Origin 校验、基础安全响应头、可选面板 TLS（rustls；20 年自签或上传 PEM；重启生效）以及可选的绑定域名访问限制。
- **认证与按角色区分的界面** — Argon2id 口令哈希；不透明会话 Cookie（HttpOnly、SameSite=Strict、7 天；库内只存 SHA-256 摘要）；按 IP 的登录限速；TOTP 二维码注册、启用、停用；修改密码与 CLI 重置密码；带 `admin` / `operator` / `viewer` 角色的成员记录；可吊销的 `read` / `admin` Bearer API 令牌。管理员校验保护管理类路由、任务输出以及全局界面状态写入（Dashboard 备忘录、应用商店首页/排序）。SPA 也做了对应处理：非管理员隐藏仅管理员可见的导航与命令面板入口，管理页有路由门禁，Dashboard 备忘录、监控阈值、网站写入均为只读，设置页只保留 General 与自己的 Account（密码/TOTP）。`operator` 与 `viewer` 目前权限相同（可读全局面板接口并管理自己的账户）；**尚未实现**按站点/节点授权。
- **监控** — 每 5 秒将 CPU、内存/交换、负载、磁盘、网络、进程快照保存在内存；支持 15m/1h/6h/24h 历史区间；CPU/内存/磁盘阈值规则与告警事件持久化；主机/进程快照、Dashboard 汇总/备忘录、管理员结束进程（仅非 dev 的 Linux）。采样重启即清空；磁盘读写序列恒为 0；没有通知。
- **应用与接管** — 已安装实例优先使用本机校验过的应用包。商店提供可升级版本。接管会重新核对 systemd 单元、二进制和配置路径，登记后仅提供服务控制。解除接管移除管理记录和授权，保留原服务及文件。旧记录缺少明确接管标记时，面板不会自动把它们归为外部服务。
- **网站与运行环境** — 支持独立部署和系统 Nginx、静态网站、反向代理、PHP-FPM、证书和访问控制。修改网站前检查版本。手动配置会在启停和重新应用时保留，重新生成前需确认。可关联现有 MySQL 或 PostgreSQL 连接及库名，从网站列表进入该库的备份页。关联不会给网站写入数据库密码。
- **文件管理** — 管理员可在本机浏览、编辑、上传、下载和归档文件。本机编辑器使用内容摘要检测并发修改。远程编辑仅开放给 Agent 管理的网站目录，支持创建目录和文件、编辑 UTF-8 文本及恢复上一版。单个远程文件上限 512 KiB，拒绝符号链接和多重硬链接。
- **任务与备份** — 任务中心仅对有对应停止机制的运行中任务显示中止按钮。中止不能撤销已经完成的系统变更。具备可安全重放的参数和实例信息时，支持最多三次重试。按 UTC Cron 备份面板、目录或数据库。对象保留份数默认为 0，表示不自动清理。启用后按计划、目标、来源与存储分组，在新副本成功后清理超额本地及远端副本。手动备份、上传未完成的副本及恢复保护副本不参与清理。
- **恢复** — 站点和应用先解压到同文件系统的临时目录，再替换目标。数据库导入前检查备份并生成当前数据的本地副本。恢复中断或失败后，记录中会显示关联副本。停止业务写入并确认目标后，可使用该副本恢复。面板数据库仍需停服后使用离线命令恢复。
- **远程节点** — 管理员可在顶部切换已登记的 Agent。支持实时监控、systemd 服务、日志、文件、端口规则和 Docker 管理。远程 Compose 支持新建、编辑、拉取、部署、停止、重启、下线及删除配置。仅管理 `<root>/docker/compose/<项目名>/compose.yaml` 下的项目，外部项目保持只读。更新主控时请同步更新被控节点的 Agent。
- **节点授权** — 面板快照排除节点凭据。离线恢复默认清除授权。仅在信任恢复后的管理员时使用 `--keep-agents`，从本机现有数据库保留 ID、名称、主机、地址和创建时间均与快照一致的有效绑定。该选项依赖原机的 `panel/cert/agent-storage.key`。
- **终端** — Linux 主机和容器使用 PTY。管理员需使用浏览器登录会话。远程终端默认关闭，可以在被控端的 `armilore agent` 启动命令中加入 `--allow-terminal`，再重启该 Agent。开启后，已授权的面板管理员可以在主机上使用 Agent 的系统权限。连接使用双向 TLS，面板定期复核会话与节点绑定。30 分钟无输入会断开。
- **MCP** — 只有启用/停用开关、密钥 CRUD 和静态工具列表。
- **前端与 i18n** — React SPA 按上述模块组织导航，基于 shadcn/ui 与 Tailwind CSS v4 设计令牌。支持明暗主题、强调色、语言切换和按页懒加载。界面文案全部放在 zh-CN / zh-TW / en 的命名空间文件里；缺少 key 或三种语言不一致时，`tsc` 会报错。删除类操作需要确认（删除网站或成员时要输入其名称）；浏览器没有 Clipboard API 时，复制会改用备用方式；遇到 401 会跳回登录页，登录后再回到原页面。

### 尚未实现 / 已知缺口

- **测试、CI 与交付** — 没有 CI 工作流，也没有集成/界面测试。有 **14 个 Rust 单元测试**，覆盖应用商店动作参数校验（`src/catalog/actions.rs`）、Nginx 站点校验/渲染（`src/sites/nginx.rs`）与表结构迁移（`src/db/migrations.rs`）。本仓库不产出发布产物；没有安装器、systemd 单元或自动升级。
- **网站与 HTTPS 验证范围** — 需在目标发行版上验证 Nginx 加载路径、认证文件读取权限、PHP-FPM 套接字和 ACME 签发续签。手动配置的回退仅还原 Nginx 文本，网站文件、数据库与证书需另行管理。
- **远程运维范围** — `armilore agent --root` 默认使用 `/opt/armilore`。文件编辑范围为 `<root>/sites/`。端口规则支持 UFW、firewalld 和 iptables，Agent 独立保存自己的规则记录。管理端口受保护，未托管的规则只供查看。远程监控提供当前采样，历史曲线和告警配置仍在本机。
- **恢复限制** — 请先停止相关写入。目录备份不包含独立挂载卷的一致性快照。单库恢复要求目标库存在。PostgreSQL 整实例导入可能遇到已有角色和数据库冲突，优先使用单库备份。MySQL 和跨库导入中断时可能留下部分修改。云端取回依赖现有备份记录和存储配置。对象副本需要手动清理。
- **应用包验证范围** — 本机包摘要用于识别已保存的内容。安装、升级和服务接管仍需按发行版进行实机验证。接管依赖可验证的 systemd 单元。
- **MCP** — 没有 RPC：所宣称的 `/api/v1/mcp/rpc` 路由不存在；没有 MCP 密钥认证、工具调用或调用记录（`mcp_logs` 从未写入）。
- **连接中断** — 节点重新登记后需重新选择节点。Compose 操作进入任务中心，连接中断时应先刷新远端项目状态，再决定是否重试。
- **授权** — 缺少成员细粒度授权：未强制站点/节点分配；`operator` / `viewer` 权限相同。`read` 令牌相当于 viewer，仍能读取全局面板数据（概览、监控、应用、网站、证书）。
- **凭据保护** — 节点令牌和客户端私钥使用本机密钥加密。数据库和存储连接密码等敏感信息仍可能保存在面板数据库中，请限制快照和备份目录的访问。

---

## 路线图

以下为规划中的产品范围；除非已在[当前状态](#当前状态)中列出，否则**均不应视为已实现**。顺序与范围都仅供参考。

| 模块 | 计划方向 |
| --- | --- |
| 应用商店 | 完成安装 / 卸载 / 升级闭环（动作与参数校验、持久化状态、日志）；之后再考虑目录签名、更新、多部署与 Compose 包。 |
| 网站与 HTTPS | 把 Nginx 配置应用闭环扩展到 Caddy/系统 Nginx 与 PHP-FPM 站点；加入 ACME HTTP-01/DNS-01 签发、续签与站点证书绑定。 |
| 运行时、数据库、容器 | 运行时与服务管理（PHP、Node.js、Python、Go）；PostgreSQL/MySQL/Redis 操作与备份；Docker 与 Compose 栈。 |
| 文件与终端 | 远程文件传输、多版本历史和会话管理。 |
| 计划任务与备份 | 恢复流程；面板、文件、应用与数据库备份；异地副本与保留策略。 |
| 日志、防火墙、节点 | 跨节点历史监控与告警，按节点分配操作权限。 |
| 访问控制与自动化 | 成员/站点/节点细粒度权限、令牌生命周期、基于 Streamable HTTP 的 MCP 与调用审计。 |
| 交付 | Linux 安装器、systemd 单元、升级路径、发布构建、CI 与自动化测试。 |

---

## 开发

### 前置条件

- 要体验完整主机能力需要 Linux。Windows 可以运行 dev 服务做界面/API 开发，但主机能力受限。
- Rust 1.95 或更新版本、Node.js 26 LTS 与 pnpm 12（版本见 `web/package.json`）。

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

[armilore-appstore](https://github.com/rowanchen-com/armilore-appstore) 提供清单、编译配方和生命周期脚本。Nginx 和 PHP 默认在本机编译，也可从 [armilore-packages](https://github.com/rowanchen-com/armilore-packages) 下载预编译包。数据库按引擎使用本机编译、预编译优先或上游二进制安装。
