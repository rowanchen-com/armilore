<p align="center">
  <img src=".github/assets/armilore.png" width="84" alt="Armilore" />
</p>

<h1 align="center">Armilore</h1>

<p align="center">An open-source Linux server panel for managing websites, databases and containers in one place.</p>

<p align="center">
  <a href="README.md">English</a> · <a href="README_zh.md">简体中文</a>
</p>

<p align="center">
  <a href="https://armilore.com">armilore.com</a> ·
  <a href="https://github.com/armilore/armilore/releases/latest">Downloads</a> ·
  <a href="https://github.com/armilore/appstore">App store</a> ·
  <a href="https://github.com/armilore/containers">Container images</a> ·
  <a href="https://github.com/armilore/armilore/issues">Issues</a>
</p>

## Quick install

Use an AMD64 or ARM64 server running systemd on one of the following releases. Run the command as root or with sudo.

- Debian 12 or 13 and Ubuntu 22.04, 24.04 or 26.04 LTS
- Rocky Linux 9 or 10 and AlmaLinux 9 or 10
- OpenCloudOS 9

```bash
curl -fsSLo armilore-install.sh https://github.com/armilore/armilore/releases/latest/download/install.sh && bash armilore-install.sh --channel stable
```

Choose the installation directory, port and login path. The app store requires Docker Engine and the Compose plugin. Accept the installation prompt or pass `--docker`. If you skip this step, run `bash armilore-install.sh --docker-only` before installing apps.

Append `--locale fr` to select the installer language and the fallback for a new panel. Supported tags are `zh-CN`, `zh-TW`, `en`, `ja`, `ko`, `de`, `fr`, `ru` and `vi`. In Settings → General & Theme, choose a language or follow your browser. Changing the language reloads the page.

The installer prints the HTTPS sign-in URL and initial credentials. On a cloud server, allow your IP address to access the panel port in the security group.

Bookmark the full entrance URL printed by the installer. Opening it sets a seven-day browser cookie and takes you to the panel without the entrance prefix. A new browser or private window needs the full URL. Signing out keeps the entrance cookie. Changing the entrance in Settings signs out other sessions and changes the URLs used by external API, MCP and Prometheus clients.

> Install on a clean Linux server without an existing panel, web server, PHP-FPM or database service.

## Upgrade

> The Compose-only catalog requires a fresh panel database. The installer does not migrate earlier test databases or convert existing applications. Export your data first and verify a restore on a separate installation before retiring the old server.

Back up important data before upgrading. Use **Check for updates** in the panel or run the command below. The panel restarts briefly. If the new service fails its health check, the installer attempts to restore the previous executable, database and configuration.

```bash
curl -fsSLo armilore-install.sh https://github.com/armilore/armilore/releases/latest/download/install.sh && bash armilore-install.sh --upgrade --channel stable
```

Run `armilore version` to see the installed version and build ID. Run `armilore status` to find the port and login path.

## Features

- **Websites and certificates** — Manage OpenResty, PHP-FPM sockets, reverse proxies and HTTPS certificates.
- **Apps and databases** — Install isolated Compose projects in `docker/apps/<instance>`. Edit mounted configuration files, inspect logs and stream SQL backups through the database container.
- **Containers** — Manage Docker containers, images and Compose projects. View logs and open terminals.
- **Servers** — Monitor resources and alerts. Manage files, firewall rules, scheduled tasks and remote nodes.

### Prometheus metrics

Optional. In **Settings → API Tokens**, issue a **Metrics only** token and copy the endpoint URL. Use the token as the Bearer credential in your Prometheus scrape configuration. This endpoint reuses the panel’s existing samples.

```text
https://<host>:<port>/<entrance>/api/v1/metrics
```

### DNS-01 webhook

Configure the managed zone (for example `example.org`), a public HTTPS URL and a bearer token. The panel sends a JSON POST with `action` (`present` or `cleanup`), `zone`, `fqdn`, `value`, `ttl` in seconds and `record_id`. Reply with HTTP 204 or HTTP 200 and a JSON object with an optional `id`. The ID is returned on cleanup. Preserve other TXT values at the same name. PowerDNS expects the server base URL without `/api/v1`. Namecheap updates the entire zone, so avoid concurrent edits.

### Web engines and runtimes

Set the HTTP and HTTPS ports and website root when installing a web engine. Use the same absolute website path in linked runtimes. Sites use the instance's Unix socket by default. The separate FastCGI port starts at `127.0.0.1:9000`. Keep it local unless a trusted client needs access. For PHP patch releases, review and confirm a rebuild. For another release series, create a parallel instance and switch sites after validation.

## License

Armilore © 2026 Rowan Chen. The panel and installer are licensed under the [GNU AGPL v3 only](LICENSE). See the [attribution notice](NOTICE) and [brand guidelines](BRANDING.md). Third-party components retain their own licenses.

The footer links to the license and source code. Run `armilore license` to read the license offline. If you modify the panel and let users interact with it over a network, prominently offer those users the corresponding source of your version at no charge.

## Terminal, logs and notifications

Use the server's verified host public key when saving an SSH target. Password sessions require `sshpass` on the panel host. For offline IP labels, optionally install a root-owned `/etc/armilore-geoip.csv` (mode 0644). Use non-overlapping rows of `first_ip,last_ip,label`, up to 500,000 rows and 32 MiB. Restart the panel after replacing the file.

SMTP uses the sender address for login and requires TLS on port 465 or STARTTLS on 587. Use a public HTTPS bot URL, including the bot token and `/sendMessage` for Telegram. For Bark use the device URL. Webhook JSON templates accept `{{payload}}` or event fields such as `{{name}}` inside strings. A configured signing secret produces `X-Armilore-Signature` with `sha256=` followed by the lowercase hex HMAC-SHA256 of the exact request body. Deduplicate deliveries by `Idempotency-Key`.
