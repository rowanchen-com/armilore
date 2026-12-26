<p align="center">
  <img src=".github/assets/armilore.png" width="84" alt="Armilore" />
</p>

<h1 align="center">Armilore</h1>

<p align="center">开源的 Linux 服务器运维面板，用一个界面管理网站、数据库和容器。</p>

<p align="center">
  <a href="README.md">English</a> · <a href="README_zh.md">简体中文</a>
</p>

<p align="center">
  <a href="https://github.com/rowanchen-com/armilore/releases/latest">版本下载</a> ·
  <a href="https://github.com/rowanchen-com/armilore-appstore">应用商店</a> ·
  <a href="https://github.com/rowanchen-com/armilore/issues">问题反馈</a>
</p>

## 快速安装

推荐使用 Debian 12 或 Ubuntu 24.04。支持运行 systemd 的 AMD64 和 ARM64 服务器。使用 root 或有 sudo 权限的账户执行以下命令。

```bash
curl -fsSLo armilore-install.sh https://github.com/rowanchen-com/armilore/releases/latest/download/install.sh && bash armilore-install.sh --channel stable
```

按提示设置安装目录、端口和安全入口，并选择是否安装 Docker。安装完成后，终端会显示 HTTPS 登录地址和初始账号密码。使用云服务器时，请在安全组中允许自己的 IP 访问面板端口。

> Armilore 仍在早期开发阶段，建议先在测试服务器上使用。

## 升级面板

已有 Rust 版 Armilore 的服务器可以直接升级到最新正式版。请先备份重要数据，升级时面板服务会短暂重启。

```bash
curl -fsSLo armilore-install.sh https://github.com/rowanchen-com/armilore/releases/latest/download/install.sh && bash armilore-install.sh --upgrade --channel stable
```

升级后运行 `armilore version` 查看版本和构建编号，运行 `armilore status` 查看端口和安全入口。

## 主要功能

- **网站与证书**　管理 Nginx、PHP、反向代理和 HTTPS 证书。
- **应用与数据库**　安装应用，管理数据库、账号和备份。
- **容器**　管理 Docker 容器、镜像和 Compose 项目，查看日志和使用终端。
- **服务器**　查看资源占用与告警，管理文件、防火墙、计划任务和远程节点。

[开发版](https://github.com/rowanchen-com/armilore/releases/tag/dev) · [软件包](https://github.com/rowanchen-com/armilore-packages) · [MIT 许可证](LICENSE)
