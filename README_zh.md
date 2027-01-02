<p align="center">
  <img src=".github/assets/armilore.png" width="84" alt="Armilore" />
</p>

<h1 align="center">Armilore</h1>

<p align="center">开源的 Linux 服务器运维面板，用一个界面管理网站、数据库和容器。</p>

<p align="center">
  <a href="README.md">English</a> · <a href="README_zh.md">简体中文</a>
</p>

<p align="center">
  <a href="https://armilore.com">armilore.com</a> ·
  <a href="https://github.com/armilore/armilore/releases/latest">版本下载</a> ·
  <a href="https://github.com/armilore/appstore">应用商店</a> ·
  <a href="https://github.com/armilore/containers">容器镜像</a> ·
  <a href="https://github.com/armilore/armilore/issues">问题反馈</a>
</p>

## 快速安装

支持使用 systemd 的 AMD64 和 ARM64 服务器。使用 root 或有 sudo 权限的账户执行以下命令。

- Debian 12、13 和 Ubuntu 22.04、24.04、26.04 LTS
- Rocky Linux 9、10 和 AlmaLinux 9、10
- OpenCloudOS 9

```bash
curl -fsSLo armilore-install.sh https://github.com/armilore/armilore/releases/latest/download/install.sh && bash armilore-install.sh --channel stable
```

按提示设置安装目录、端口和安全入口。应用商店依赖 Docker Engine 和 Compose 插件，可按提示安装或使用 `--docker`。如果选择跳过，请在安装应用前运行 `bash armilore-install.sh --docker-only`。

在命令末尾加上 `--locale zh-CN` 可指定安装界面语言，浏览器没有匹配语言时新面板也会使用它。支持 `zh-CN`、`zh-TW`、`en`、`ja`、`ko`、`de`、`fr`、`ru` 和 `vi`。在「面板设置 → 通用与外观」中可切换语言或选择跟随浏览器，更改后页面会自动刷新。

安装完成后，终端会显示 HTTPS 登录地址和初始账号密码。使用云服务器时，请在安全组中允许自己的 IP 访问面板端口。

请收藏安装器显示的完整入口地址。首次打开后，浏览器会保存 7 天有效的入口 Cookie，后续页面地址不再带入口前缀。退出登录会保留入口 Cookie，换浏览器或使用无痕窗口时仍需打开完整地址。在面板设置中更换入口会让其他会话退出，外部 API、MCP 和 Prometheus 客户端也需更新地址。

> 请使用干净的 Linux 服务器安装，避免与已有面板、Web 服务、PHP-FPM 或数据库冲突。

## 升级面板

> 本次纯 Compose 架构需要全新的面板数据库。安装器不会迁移旧测试数据库或自动转换已有应用。请先导出数据，在单独的新环境中验证恢复结果后再停用旧环境。

请先备份重要数据。在面板中点击「检查更新」或运行下方命令。升级时面板会短暂重启，若新版未通过健康检查，安装器会尝试恢复旧版主程序、数据库和配置。

```bash
curl -fsSLo armilore-install.sh https://github.com/armilore/armilore/releases/latest/download/install.sh && bash armilore-install.sh --upgrade --channel stable
```

升级后运行 `armilore version` 查看版本和构建编号，运行 `armilore status` 查看端口和安全入口。

## 主要功能

- **网站与证书**　管理 OpenResty、PHP-FPM 套接字、反向代理和 HTTPS 证书。
- **应用与数据库**　每个实例在 `docker/apps/<实例名>` 下使用独立 Compose 项目。支持编辑挂载配置、查看日志和通过数据库容器流式备份 SQL 数据。
- **容器**　管理 Docker 容器、镜像和 Compose 项目，查看日志和使用终端。
- **服务器**　查看资源占用与告警，管理文件、防火墙、计划任务和远程节点。

### Prometheus 监控

如果需要接入 Prometheus，在**设置 → API 令牌**中签发「仅监控指标」令牌，复制采集地址，并将令牌用作 Bearer 凭据。接口复用面板已有采样，单机查看概览无需配置。

```text
https://<主机>:<端口>/<安全入口>/api/v1/metrics
```

### DNS-01 Webhook

填写托管区域（如 `example.org`）、公网 HTTPS 地址和 Bearer 令牌。面板发送 JSON POST，字段包括 `action`（添加为 `present`，清理为 `cleanup`）、`zone`、`fqdn`、`value`、`ttl`（秒）和 `record_id`。成功时返回 HTTP 204，或 HTTP 200 与可选含 `id` 的 JSON 对象。清理时会传回该 ID，只应删除对应验证值，保留其他同名 TXT。PowerDNS 请填写不含 `/api/v1` 的服务根地址。Namecheap 会回写整个区域，请避开并发编辑。

### Web 引擎与运行环境

安装 Web 引擎时可指定 HTTP、HTTPS 端口和网站根目录。关联的运行环境需挂载同一绝对路径。网站默认使用实例的 Unix 套接字，独立 FastCGI 端口默认绑定 `127.0.0.1:9000`。仅在可信客户端需要访问时开放端口。PHP 同系列补丁更新需审核并确认重建，跨系列请并行创建新实例，验证后切换网站。

## 许可证

Armilore © 2026 Rowan Chen。面板和安装器采用 [GNU AGPL 第 3 版](LICENSE)（仅此版本）。请保留[原作者署名](NOTICE)，品牌使用见[品牌说明](BRANDING.md)。第三方组件沿用各自的许可证。

面板页脚可查看许可证和源码，离线可运行 `armilore license`。如果你修改面板并通过网络向用户提供服务，请在显眼位置向这些用户提供免费获取该修改版对应源码的入口。

## 终端、日志与通知

录入 SSH 主机时，请从目标服务器核实主机公钥。密码登录要求面板主机安装 `sshpass`。如需离线 IP 归属地，可在 `/etc/armilore-geoip.csv` 放置由 root 持有、权限为 0644 的数据文件。每行按 `起始IP,结束IP,归属地` 填写，区间不能重叠，上限 50 万行、32 MiB。替换后重启面板。

SMTP 使用发件邮箱登录，支持 465 端口 TLS 和 587 端口 STARTTLS。机器人使用公网 HTTPS 地址，Telegram 填写含令牌和 `/sendMessage` 的完整地址，Bark 使用设备地址。Webhook JSON 模板可在字符串中引用 `{{payload}}` 或 `{{name}}` 等事件字段。配置签名密钥后，`X-Armilore-Signature` 包含 `sha256=` 前缀及请求正文原始字节的 HMAC-SHA256 小写十六进制值，接收端可按 `Idempotency-Key` 去重。
