<p align="center">
  <img src=".github/assets/armilore.png" width="84" alt="Armilore" />
</p>

<h1 align="center">Armilore</h1>

<p align="center">An open-source Linux server panel for managing websites, databases and containers in one place.</p>

<p align="center">
  <a href="README.md">English</a> · <a href="README_zh.md">简体中文</a>
</p>

<p align="center">
  <a href="https://github.com/rowanchen-com/armilore/releases/latest">Downloads</a> ·
  <a href="https://github.com/rowanchen-com/armilore-appstore">App store</a> ·
  <a href="https://github.com/rowanchen-com/armilore/issues">Issues</a>
</p>

## Quick install

We recommend Debian 12 or Ubuntu 24.04 on an AMD64 or ARM64 server running systemd. Run the command as root or with an account that has sudo access.

```bash
curl -fsSLo armilore-install.sh https://github.com/rowanchen-com/armilore/releases/latest/download/install.sh && bash armilore-install.sh --channel stable
```

Choose the installation directory, port and login path, then decide whether to install Docker. The installer prints the HTTPS sign-in URL and initial credentials. On a cloud server, allow your IP address to access the panel port in the security group.

> Armilore is in early development. Try it on a test server first.

## Upgrade

To upgrade an existing Rust installation to the latest stable release, back up important data and run the command below. The panel service will restart briefly.

```bash
curl -fsSLo armilore-install.sh https://github.com/rowanchen-com/armilore/releases/latest/download/install.sh && bash armilore-install.sh --upgrade --channel stable
```

Run `armilore version` to see the installed version and build ID. Run `armilore status` to find the port and login path.

## Features

- **Websites and certificates** — Manage Nginx, PHP, reverse proxies and HTTPS certificates.
- **Apps and databases** — Install applications, manage database users and back up data.
- **Containers** — Manage Docker containers, images and Compose projects. View logs and open terminals.
- **Servers** — Monitor resources and alerts. Manage files, firewall rules, scheduled tasks and remote nodes.

[Development builds](https://github.com/rowanchen-com/armilore/releases/tag/dev) · [Packages](https://github.com/rowanchen-com/armilore-packages) · [MIT license](LICENSE)
