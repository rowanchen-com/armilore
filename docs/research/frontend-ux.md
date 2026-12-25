# Armilore frontend UX research: what to learn from 1Panel v2 and AcePanel

Read-only study of three frontends. Every claim cites a source path. Code was read, not run (no dev
servers, no builds). 1Panel's enterprise (xpack) views are not in the checkout; routes that load
them are listed but not described.

## Citation prefixes

| Prefix   | Root                                                                                          |
| -------- | --------------------------------------------------------------------------------------------- |
| `1P/`    | `d:\Projects\Github\1Panel\frontend\src\` (Vue 3, Element Plus 2.14, Pinia, vue-i18n; package "version": "2.0") |
| `AP/`    | `d:\Projects\Github\acepanel\web\src\` (Vue 3, Naive UI, UnoCSS, Alova, vue3-gettext)          |
| `AR/`    | `d:\Projects\Github\armilore\web\src\` (React 19, TypeScript, Tailwind v4, shadcn/ui on Radix) |
| `AR-BE/` | `d:\Projects\Github\armilore\src\` (Rust backend)                                              |

`:L10-20` means lines 10 to 20 in the checkout read for this note; line numbers drift. "AcePanel
AGENTS.md" is `d:\Projects\Github\acepanel\AGENTS.md`. "Armilore README" is
`d:\Projects\Github\armilore\README_zh.md`; "web README" is `d:\Projects\Github\armilore\web\README.md`.

---

## 0. Short version

- Both reference panels build every page from the same few primitives: a table with
  search/filter/pagination/selection, a confirm dialog that makes the user prove intent before
  destructive work, a status tag that knows every state name, a log viewer that tails task output,
  and a task center that keeps long work visible after the form closes. Armilore has none of these
  as shared components. Each page re-implements a subset with `window.confirm`, raw status strings
  and `toast.error(String(err))`.
- The largest problems on pages Armilore already ships:
  - deletes without confirmation (websites, certificates, members, tokens, nodes, DB profiles, MCP keys);
  - an app-action dialog that cannot be closed for up to 31 minutes while the task runs, with no
    output until it ends;
  - no website edit UI, although the backend already accepts updates;
  - copy-to-clipboard that silently fails on plain HTTP and still reports success;
  - no handling of an expired session;
  - error toasts prefixed with "Error:";
  - an About/update dialog that always says "up to date".
- Build first: the API error/401 layer, `ConfirmDialog`/`useConfirm`, `AsyncButton`,
  `StatusBadge`, `CopyButton`, `DataTable` (TanStack Table), a `TaskCenter` with a `LogViewer`, then
  a CodeMirror 6 `CodeEditor`.

---

## 1. Information architecture

### 1.1 1Panel v2

How the menu is built. Each file in `1P/routers/modules/*.ts` exports one top-level route with a
`sort` value. `1P/routers/router.ts:L1-58` collects them with `import.meta.glob`, sorts by `sort`,
drops children marked `hidden: true` from the sidebar and prepends Home. Hidden children are the
page's sub-tabs: a `RouterButton` strip at the top of the page renders them as route links, can show
a dot badge with a count, and drops buttons the user may not open (`1P/components/router-button/index.vue:L1-30, L76-87, L94-110`).
The sidebar is an `el-menu` (`1P/layout/components/Sidebar/index.vue:L1-60`). Its footer holds a node
switcher whose dot badge shows the number of running tasks and opens the task center
(`1P/layout/components/Sidebar/components/Collapse.vue:L1-35, L256`).

| sort | Sidebar item      | Sub-pages (tab strip)                                                                                                                   | Source                                                                       |
| ---- | ----------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| 0    | Home `/`          | none                                                                                                                                    | `1P/routers/router.ts:L9-25`                                                 |
| 2    | App Store `/apps` | All · Installed · Upgradable (count badge) · Settings                                                                                   | `1P/routers/modules/app-store.ts`, `1P/views/app-store/index.vue:L20-38`     |
| 3    | AI                | Model services · Ollama · GPU (current, history, groups) · Agents · MCP (panel MCP access, MCP servers)                                 | `1P/routers/modules/ai.ts`                                                   |
| 4    | Websites          | Websites · SSL (hidden: self-signed CA, ACME accounts, DNS accounts) · Templates · Runtimes (PHP; hidden: Node, Java, Go, Python, .NET) · site page `/websites/:id/config/:tab` | `1P/routers/modules/website.ts`                                              |
| 5    | Databases         | MySQL (+ remote, per-DB settings) · PostgreSQL (+ remote, settings) · Redis (+ remote) · MongoDB (+ remote)                            | `1P/routers/modules/database.ts`                                             |
| 6    | Containers        | Dashboard · Containers (+ create page) · Images · Networks · Volumes · Repositories · Compose · Compose templates · Settings            | `1P/routers/modules/container.ts`                                            |
| 6.5  | VM (xpack)        | overview, list, …                                                                                                                       | `1P/routers/modules/vm.ts`                                                   |
| 7    | System (hosts)    | Files · Monitor (+ export, settings) · Firewall (rules, Docker guard, forwarding, settings) · Disks · Processes (processes, network) · SSH (config, login logs, sessions) | `1P/routers/modules/host.ts`                                                 |
| 8    | Terminal          | none                                                                                                                                    | `1P/routers/modules/terminal.ts`                                             |
| 9    | Cron jobs         | Cron jobs (+ create/edit page) · Script library                                                                                         | `1P/routers/modules/cronjob.ts`                                              |
| 9    | Toolbox           | Device · Supervisor · ClamAV · FTP · Fail2Ban · Disk clean                                                                              | `1P/routers/modules/toolbox.ts`                                              |
| 11   | Logs              | Operation · Login · Website · System · Host system · SSH · Task                                                                         | `1P/routers/modules/log.ts`, `1P/views/log/router/index.vue`                 |
| 12   | Settings          | Panel · Safe · Alerts · Backup accounts · Snapshots · License · API keys · About                                                        | `1P/routers/modules/setting.ts`, `1P/views/setting/index.vue:L15-75`         |

Global chrome: optional page tabs with keep-alive (`1P/layout/index.vue:L36-48`), the task list
drawer (`1P/components/task-list/index.vue`), a terminal dock, a full-screen loading overlay when the
server reports a restart or upgrade (`1P/api/index.ts:L109-116`, `1P/layout/index.vue:L150-185`), and
a user drawer with password, MFA and passkeys (`1P/layout/components/Sidebar/components/user-info/index.vue`).
Every request carries the selected node (`1P/api/index.ts:L40-47`), so the whole UI switches node at
once.

### 1.2 AcePanel

Each module declares `views/<module>/route.ts`; `AP/router/routes/index.ts:L46-53` collects them. The
menu is flat (no groups), ordered by `order`, and an admin can hide items with the `hidden_menu`
setting (`AP/main.ts:L20-33`, `AP/layouts/sidebar/components/SideMenu.vue:L50-65`). Sub-pages are
`n-tabs` in the `PageContainer` tabs slot (`AP/components/system/PageContainer.vue:L27-34`) and live
in component state; a few read `?tab=` (`AP/views/task/IndexView.vue:L12-13`).

| order | Item                  | Tabs                                                                                                        | Source                                      |
| ----- | --------------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| 0     | Home                  | (hidden Update page)                                                                                        | `AP/views/home/route.ts`                    |
| 1     | Apps                  | Installed · Native App · Operating Environment · Container Template                                         | `AP/views/app/IndexView.vue:L29-50`         |
| 2     | Container             | Containers · Compose · Images · Networks · Volumes                                                          | `AP/views/container/IndexView.vue:L31-35`   |
| 3     | Website               | All · Reverse Proxy · PHP · Pure Static · Stats · Settings                                                  | `AP/views/website/IndexView.vue:L24-31`     |
| 4     | Project               | project list                                                                                                | `AP/views/project/route.ts`                 |
| 5     | Database              | one tab per installed engine · User · Server                                                                | `AP/views/database/IndexView.vue:L117-127`  |
| 10    | Certificate           | Certificate · Account · DNS                                                                                 | `AP/views/cert/IndexView.vue:L65-67`        |
| 30    | Monitoring            | System · Alerts · Settings                                                                                  | `AP/views/monitor/IndexView.vue`            |
| 35    | Logs                  | Operation · Database · HTTP · SSH                                                                           | `AP/views/log/IndexView.vue:L20-26`         |
| 40    | Security              | Port Rules · IP Rules · IP Subscriptions · Port Forwarding (only while the firewall runs) · Scan Awareness · Tamper Protection · Settings | `AP/views/firewall/IndexView.vue:L40-52`    |
| 50    | Files                 | multi-tab file manager                                                                                      | `AP/views/file/IndexView.vue`               |
| 60    | Backup                | Website · one tab per installed DB type · Storage                                                           | `AP/views/backup/IndexView.vue:L18-29`      |
| 70    | Terminal (keep-alive) | session tabs                                                                                                | `AP/views/ssh/route.ts`                     |
| 80    | Task                  | Scheduled Tasks · Panel Tasks                                                                               | `AP/views/task/IndexView.vue:L17-22`        |
| 90    | Toolbox               | System · Process · Disk (LVM, RAID, SMART) · Network · SSH · Log · Panel · Webhook · Benchmark · Migration | `AP/views/toolbox/*.vue`                    |
| 999   | Setting               | Basic · Safe · User                                                                                         | `AP/views/setting/IndexView.vue:L120-127`   |

Hidden routes: `/apps/<slug>` management pages for installed apps (Nginx: running status, main
config editor, parameter tuning, stream, load status, runtime log, error log;
`AP/views/apps/nginx/NginxIndex.vue:L19-46`) and `/environment/<lang>/:slug`. A route guard sends the
user to the App Store with a message when the page's engine is not installed
(`AP/router/guard/app-install-guard.ts:L19-34`).

Global chrome: a header task indicator polled every 3 s (`AP/layouts/header/components/TaskStatus.vue:L9-12`),
sticky note, reload, fullscreen, theme and user menu (`AP/layouts/header/IndexView.vue:L36-46`), a page
tab bar, and a banner for backend faults (`AP/layouts/IndexView.vue:L51`, `AP/components/system/HealthBanner.vue`).

### 1.3 Armilore today

`AR/config/navigation.ts:L39-77` defines four groups (labels from `AR/locales/en/nav.ts`):

| Group (en / zh-CN)           | Items                                                                                                   |
| ---------------------------- | ------------------------------------------------------------------------------------------------------- |
| Workspace / 工作台           | Overview `/`, App Store `/apps`, Monitor `/monitor`                                                     |
| Web & Services / 网站与服务  | Websites `/websites`, Runtimes `/runtimes`, Databases `/databases`\*, Containers `/containers`\*        |
| Host Operations / 主机运维   | Files\*, Terminal\*, Schedules\*, Firewall\*, Services & Host `/system`, Nodes\*, Backups\*             |
| System / 系统管理            | Tasks\*, Audit Logs\*, MCP Gateway\*, Settings                                                          |

`*` = admin only (`AR/config/navigation.ts:L54-74`, enforced again by `AdminOnly` in `AR/app.tsx:L62-80`).

Observations:

- Tabs are component state, not URL state: Websites sites/certificates (`AR/pages/websites-page.tsx:L102, L266-279`),
  Settings (`AR/pages/settings-page.tsx:L163-166, L292-300`), Apps all/installed
  (`AR/pages/apps-page.tsx:L42`). A reload or shared link always lands on the first tab.
- The dashboard's quick-app link `/apps?focus=<id>` (`AR/pages/dashboard-page.tsx:L635`) does nothing:
  `AppsPage` never reads the query string (`AR/pages/apps-page.tsx:L1-35` imports nothing from the router).
- "Services & Host" (`/system`) only shows disks and network interfaces (`AR/pages/system-page.tsx:L42-98`).
  The label promises service management that does not exist.
- Certificates are a tab inside Websites. Both references give them their own page.
- Tasks and Schedules are separate top-level items. AcePanel puts cron jobs and panel tasks under one
  "Task" page (`AP/views/task/IndexView.vue`); 1Panel shows tasks in a drawer reachable from anywhere
  (`1P/components/task-list/index.vue`).
- Runtimes and Databases list App Store packages filtered by group (`AR/pages/runtimes-page.tsx`,
  `AR/components/capability-apps-card.tsx`), plus DB connection profiles on Databases.

### 1.4 Comparison

| Topic                    | 1Panel                                       | AcePanel                                   | Armilore                         |
| ------------------------ | -------------------------------------------- | ------------------------------------------ | -------------------------------- |
| Menu shape               | 12 top items (13 with xpack VM), each with a tab strip | 16 flat items, tabs inside pages           | 4 groups, 18 items, few tabs     |
| Sub-page addressing      | one route per tab (`/apps/installed`)        | component state, some `?tab=`              | component state                  |
| Certificates             | own item under Websites                      | own item                                   | tab in Websites                  |
| Runtimes                 | under Websites, one tab per language         | Apps tab + `/environment/...` pages        | App Store packages by group      |
| Tasks                    | global drawer + Logs → Task tab              | header window + Task page tab              | own page                         |
| Logs                     | 7 tabs                                       | 4 tabs                                     | one audit table                  |
| Per-app management       | Installed card: params, logs, terminal, backups | `/apps/<slug>` pages                    | action dialog only               |
| Hiding modules           | menu settings (`1P/views/setting/panel/hidemenu/index.vue`) | `hidden_menu` setting       | role only                        |
| Node scope               | global node switcher, header on every request | n/a                                       | inventory page only              |

### 1.5 Recommended Armilore menu and page structure

Principles:

1. Keep groups. Both references show that 15+ flat items get long; Armilore's grouping already helps.
2. Make every tab a URL (nested route or `?tab=` with `useSearchParams`) so reloads, the command
   palette and dashboard links land on the right tab. 1Panel's tab strip is route-based
   (`1P/components/router-button/index.vue:L94-110`).
3. Do not list read-only placeholders as peers of working pages. Either show a "Preview" `Badge` next
   to the nav label or fold the page into a tab of a related page until the backend exists.
4. Give objects with several setting groups a detail route, like 1Panel's
   `/websites/:id/config/:tab` (`1P/routers/modules/website.ts`, `1P/views/website/website/config/index.vue:L1-40`).
5. When nodes become real (agents), copy 1Panel's global node switcher (node in a header on every
   request, `1P/api/index.ts:L40-47`) instead of per-page node selectors.

Proposed tree (route → tabs; "(later)" needs backend work first):

- **Overview** `/`
- **Apps & Websites** (应用与网站)
  - App Store `/apps` → All · Installed · Updates (count badge); app detail as a sheet via `?app=<id>`;
    `?install=<id>` opens the install form
  - Websites `/websites` → list; detail `/websites/:id/:tab` with Overview · Domains · Site · HTTPS (later) · Logs (later) · Config
  - Certificates `/certificates` → Certificates (later: ACME accounts · DNS accounts)
  - Runtimes `/runtimes` → one tab per runtime group in the catalog
  - Databases `/databases` → Connections (later: one tab per engine, users)
  - Containers `/containers` → Containers (later: Compose · Images · Networks · Volumes)
- **Host** (主机)
  - Monitor `/monitor` → Charts · Processes · Alerts (rules + events) · Disks & Network (absorbs `/system`)
  - Files `/files`
  - Terminal `/terminal`
  - Firewall `/firewall` → Rules · Backend report
- **Automation** (自动化)
  - Cron `/cron` → Jobs · Run history (rename "Schedules"; keep a `/schedules` redirect)
  - Backups `/backups` → Panel snapshots (later: Websites · Databases · Storage)
  - Tasks `/tasks` → full history, plus a global Task Center sheet opened from the header
- **Platform** (平台)
  - Nodes `/nodes`
  - Logs `/logs` → Operations (later: Logins · Tasks · System)
  - MCP `/mcp` → Keys · Tools (later: Calls)
  - Settings `/settings` → General · Account · Panel access · Members · API tokens · About

Why: it keeps Armilore's grouping, matches both references on Certificates and Logs, puts `/system`
data where users look for host health, and gives every user one place for their own account while
admins see the panel-wide tabs.

---

## 2. Page-by-page feature and flow comparison

Each subsection lists what the references do, Armilore today, and the details worth copying.

### 2.1 Dashboard / overview

1Panel (`1P/views/home/index.vue`):

- Warning when the safe entrance is unset, with a link to the setting (`:L13-33`).
- Overview counts that link to their pages, configurable quick-jump items, a quick-directories counter (`:L37-73`).
- Status gauges (load, CPU, memory, disks; GPU tab) and a monitor card with network/IO toggle and NIC/disk selectors (`:L74-180`).
- Carousel of system info, memo and nodes, with refresh, hide-sensitive-info and copy buttons (`:L245-330`, `:L308`).
- Installed-app launcher (`1P/views/home/app/index.vue`).

AcePanel (`AP/views/home/IndexView.vue`):

- Red alert when the panel is opened over plain HTTP, info when the OS is end-of-life, warning when
  the OS is unsupported (`:L455-485`).
- Header with counts linked to pages, a Restart dropdown (panel, or server with a confirmation;
  polling pauses during restart) and Update (`:L340-380`, `:L485-525`).
- Resource overview with a load-details popover, quick apps, environment info, realtime network/disk
  chart with device and unit selectors (`:L526-930`).
- The memo lives in the header as a sticky note that saves on blur (`AP/layouts/header/components/StickyNote.vue`).

Armilore (`AR/pages/dashboard-page.tsx`): KPI tiles that link to pages and hide admin-only ones
(`:L348-394`, `:L414-441`); gauges (`:L443-490`); one chart with metric tabs and 15m/1h/6h/24h ranges,
created once and updated in place (`:L208-333`); system info with IP masking and copy (`:L537-585`);
memo editable by admins only, with a read-only notice (`:L587-612`); quick apps (`:L618-657`); recent
tasks (`:L660-700`). Polls every 5 s (`:L201-205`).

Copy:

- Security and health notices at the top: plain HTTP, default entrance, Nginx missing
  (`AP/views/home/IndexView.vue:L455-485`, `AP/components/system/HealthBanner.vue`, `1P/views/home/index.vue:L13-33`).
- Pause polling while the browser tab is hidden. Armilore already does this on Tasks and Schedules
  (`AR/pages/tasks-page.tsx:L46-50`) but not on the dashboard.
- Recent tasks with the shared status badge, opening the task log.
- Working quick-app deep link (1.3).

### 2.2 App store

**List and filters**

- 1Panel: category tags, sync buttons that open a task log, "current architecture only", "show
  local apps", search, pagination 30/60/90, and a mask with a call to action when Docker is missing
  (`1P/views/app-store/apps/index.vue:L3-66`). The deep link `/apps/all?install=<key>` opens the
  install drawer (same file, `onMounted`).
- AcePanel: category tags, search, server-paginated table with icon, name, description, installed
  version, a "Show in Home" switch with per-row loading, and actions
  (`AP/views/app/AppView.vue`, `AP/views/app/composables/useAppColumns.ts:L55-75`).

**Detail**

- 1Panel: drawer with icon, description, website and GitHub links, memory requirement, supported
  architectures, README rendered as Markdown, Install button (`1P/views/app-store/detail/index.vue:L2-75`).

**Install form with typed params**

- 1Panel: drawer with warnings for host network mode and memory requirement; a "Basic" section
  (name, version, generated fields) and an "Advanced" section (container name, port exposure,
  restart policy, CPU and memory limits with allowed ranges, pull image, edit compose in a YAML
  editor) (`1P/views/app-store/detail/form/index.vue:L1-200`). The field renderer supports text,
  number, password with show/hide, select (multiple, allow-create), "service" (pick a running
  dependency, or an "install it" link when none exists) and an app → service cascade. Fields marked
  `random` get a random suffix; required fields get rules; the manifest can name a validation rule
  (`1P/views/app-store/detail/params/index.vue:L1-125`, `handleParams` in the script). Validation
  scrolls to the first error and expands the collapsed section that contains it
  (`form/index.vue:L19-23`).
- AcePanel: install modal with a channel select, read-only version, release notes and an optional
  "custom compile params" section (`AP/views/app/VersionModal.vue:L95-150`). Container templates use a
  4-step wizard (mode → configuration → preview & edit → confirm) with per-type validation, e.g. URL
  fields checked with `new URL()` (`AP/views/app/TemplateDeployModal.vue:L16-21, L70-100`).

**Submit and progress**

- 1Panel: the client generates the task UUID, posts the install, closes the drawer and opens the
  task log dialog for that UUID, which tails output (`1P/views/app-store/detail/install/index.vue:L104-120`).
- AcePanel: posts, closes the modal and toasts "Task submitted, please check the progress in
  background tasks"; the header task icon spins while tasks run (`AP/views/app/VersionModal.vue:L58-72`,
  `AP/layouts/header/components/TaskStatus.vue`).

**Installed apps, upgrade, uninstall**

- 1Panel installed cards: rebuild, restart, start, stop, uninstall, params, each enabled per state
  (Stop only when Running; everything off while Upgrading, Rebuilding or Uninstalling)
  (`1P/views/app-store/installed/index.vue:L334-420`). Non-destructive operations confirm with a
  message box (`:L320-330`) and the list refreshes at 0, 3 and 15 s afterwards (`:L300-312`). Cards
  link to logs, backups, terminal, folder and container (`1P/views/app-store/installed/app/card.vue:L18-26`).
  Sort mode has Save/Cancel (`installed/index.vue:L12-24`).
- 1Panel uninstall: asks the backend which resources depend on the app and lists them first
  (`installed/index.vue:L272-283`); otherwise a dialog with "force", "delete backups", "delete image"
  and "delete database" options, plus a text field where the user types the app name before Confirm
  enables; afterwards it opens the task log (`1P/views/app-store/installed/delete/index.vue:L1-50, L100-127`).
- 1Panel upgrade: drawer with version select, "back up before upgrade" (on by default), pull image,
  delete old image, compose diff and custom compose (`1P/views/app-store/installed/upgrade/index.vue:L1-115`),
  and "ignore this update" for one version or all.
- AcePanel: Update asks for confirmation naming the target version and warning that configuration
  may reset; Uninstall enables its button only after a 5-second countdown and warns harder for web
  servers (`AP/views/app/composables/useAppColumns.ts:L85-140`). The Installed view shows apps,
  runtimes and compose stacks as cards, has select-all with an indeterminate state for bulk update,
  and drag sort with a draft plus Save/Cancel (`AP/views/app/InstalledView.vue:L120-175, L185-230`).

**Armilore** (`AR/pages/apps-page.tsx`): All/Installed tabs with counts, search, group chips
(`:L259-321`); sort mode with drag and up/down that saves after every move (`:L119-149`, `:L346`);
cards with logo, version, group, installed badge and a pin-to-home switch (`:L338-450`); one dialog per
app listing manifest actions (`:L453-556`); typed fields (text/password/select) with required checks,
hints and version defaults (`:L207-256`); `window.confirm(actionLabel)` for destructive actions
(`:L212, L251`); task polling that keeps the dialog open and refuses to close it until the task ends
(`:L167-205`, `AR/lib/app-catalog.ts:L79-112`). Runtime/database cards install with one click and no
confirmation, keep showing "Install" for installed packages, and send packages that need a form to
`/apps` without context (`AR/components/capability-apps-card.tsx:L55-128`).

Copy:

- Close the dialog after queueing; show progress in a task center and on the card (busy status badge).
- Uninstall: dependency list (when the backend can provide it), option checkboxes, type-the-name confirm.
- An "Updates" tab with a count badge. The data model already has `preference.ignored_update`
  (`AR/lib/app-catalog.ts:L39-44`), so "ignore this version" may be UI-only.
- A detail sheet: description, homepage, versions, capabilities, actions.
- Sort with a draft and Save/Cancel instead of saving every move.
- Client-side `field.pattern` check with an inline error (the type carries it: `AR/lib/app-catalog.ts:L20-21`).
- `?install=<id>` so Runtimes/Databases open the right form directly.

### 2.3 Websites

**List**

- 1Panel columns: selection; primary domain with favorite, quick domain edit and SSL-mismatch
  warning; type with app/runtime/parent name; site folder link into the file manager; status as a
  clickable start/stop tag; protocol; expiry editable inline with "never" and "next year" shortcuts;
  SSL expiry colored by state; remark edited inline; row actions with overflow (config, backups,
  restore, delete) (`1P/views/website/website/index.vue:L64-275, L656-700`). Toolbar: create, groups,
  default site, table/card switch, type filter, group filter, search, refresh, column chooser
  (`:L22-63`). Batch bar: selection plus an operation (start, stop, delete, set group, set HTTPS,
  change PHP) and "Batch (n)" (`:L275-316`). A banner shows the web server's status and version with
  start/stop/restart/reload/settings (`1P/components/app-status/index.vue:L1-80`). When the server is
  missing or stopped the list is masked with "install OpenResty" or "start OpenResty" (`index.vue:L318-335`).
- AcePanel columns: selection; name (click to edit) with a popover listing every domain with
  open/copy; type tag (Reverse Proxy, PHP x.y, Pure Static); running switch with per-row loading;
  directory tag that opens the file manager there; HTTPS switch (opens the editor); certificate
  expiry tag ("Not configured", "Expires in N days", "Expired N days ago", colored); inline expiry
  picker; remark saved on blur with per-cell saving state; Edit; Delete in a popconfirm with a 5 s
  countdown and checkboxes "delete website directory" and "delete database"
  (`AP/views/website/ListView.vue:L37-330, L281, L311`). Toolbar: Create, Bulk create, bulk delete
  with countdown; search debounced 300 ms; server pagination (`:L340-440, L345, L409`).

**Create wizard per site type**

- 1Panel: drawer at 60% width; type radio (one-click app, runtime, static, reverse proxy, sub-site,
  stream); group; domain rows (domain, punycode host, port, "open firewall", SSL) with add/remove and
  a batch textarea (`1P/views/website/website/create/index.vue:L1-220`,
  `1P/views/website/website/domain-create/index.vue:L1-100, L150-160`); alias with path preview, IPv6,
  HTTPS with ACME account and certificate pickers, FTP account, database for runtime sites, remark
  (`create/index.vue:L220-420`).
- AcePanel: modal with type select; unique name (used for directory and database names); domain and
  port list editors; PHP version and database (name/user auto-filled, random password) for PHP sites;
  directory with a path picker; proxy target; remark. The form resets on every open and drops 443
  while no certificate exists (`AP/views/website/CreateModal.vue:L22-120`). Partial failures come back
  as warnings shown in a dialog instead of a success toast (`AP/utils/website.ts:L5-16`).

**Site detail tabs**

- 1Panel: page `/websites/:id/config/:tab` with Basic / Log / Resources. Basic has vertical tabs:
  domains, site path, default document, rate limit, proxy, load balancing, basic auth, CORS, HTTPS,
  real IP, rewrite, anti-leech, redirect, PHP, resources, other. The last tab is remembered per site
  (`1P/views/website/website/config/index.vue:L1-40`, `config/basic/index.vue:L1-130`). Rewrite: preset
  select, CodeMirror nginx editor, "save and reload", "save as custom preset"
  (`config/basic/rewrite/index.vue:L1-35`). Raw config file editor with "save and reload"
  (`config/resource/nginx/index.vue`). Logs: enable switch, tailing viewer, clean with confirmation
  (`config/log/log-fiile/index.vue`).
- AcePanel: one large modal with tabs Domain & Listening (domains, listen addresses with HTTPS/QUIC
  flags), Basic (paths with picker, default docs, PHP version, open_basedir), Upstreams and Proxies
  (draggable cards), HTTPS (certificate summary, main switch, existing cert, HSTS, HTTP redirect, OCSP,
  TLS versions, PEM fields), Rewrite (presets + Monaco), Redirects (draggable rule cards), Advanced,
  Custom Configs (Monaco per snippet with scope), Access/Error Log (realtime). Footer: Clear Logs on
  log tabs, One-click certificate on the HTTPS tab, Reset Configuration (confirmed), Cancel, Save
  (`AP/views/website/EditModal.vue:L452-940`). Options a web server cannot do are hidden with a
  `features` object (`:L117, L152, L482, L637, L679`; rule in AcePanel AGENTS.md backend conventions).

**Delete**

- 1Panel: force delete, delete app (one-click sites), delete backups, delete database (runtime
  sites), sub-site warning, and type-the-domain confirmation (`1P/views/website/website/delete/index.vue:L1-50`).

**Armilore** (`AR/pages/websites-page.tsx`): Sites/Certificates tabs with counts; columns domain,
engine, type, config status (draft/applied/error with inline error text and applied time), enabled
switch, actions Preview/Apply/Delete (`:L293-420`, `:L318-352`); one site action at a time so Nginx
reloads cannot race (`:L116-117`); create dialog with domain, a disabled Nginx-only engine select with
an explanation, type static/proxy and upstream (`:L486-570`); preview dialog with the rendered config
(`:L574-585`). Delete has no confirmation (`:L211-222`). No edit, search, remark column or Nginx
status. The backend already supports edits: `POST /websites` accepts an optional `id` and updates
name, domain, type, enabled, remark and spec (`AR-BE/handlers/websites.rs:L121-135, L199-232`), and the
list returns `spec` and `remark` (`AR-BE/handlers/websites.rs:L83-110`).

Copy:

- A site detail route whose tabs match what the backend renders today: Overview (status, apply
  result, config path, last error), Domains, Site (root for static, upstream for proxy), Config
  (read-only preview now; editor later); HTTPS and Logs when the backend has them.
- Delete with type-the-domain confirmation (and later "also delete site directory").
- A web server status banner and an "install Nginx" call to action when apply cannot work (the
  backend checks the same conditions before `nginx -t`; Armilore README, 网站 section).
- Search, remark column, a link popover with the site URL and copy.
- Show apply errors (`nginx -t` output) in a dialog that can be read and copied, not only in a toast
  or a clipped cell (`AR/pages/websites-page.tsx:L161, L347-351`).

### 2.4 Certificates

- 1Panel SSL page: toolbar Create (ACME), Upload, self-signed CA, ACME accounts, DNS accounts, batch
  delete; columns primary domain, other domains, issue type, ACME account, status with error tooltip,
  log, issuer, remark, auto-renew switch, expiry; row actions detail, apply, update, edit, push/sync,
  download, delete, delete-and-revoke (`1P/views/website/ssl/index.vue:L1-200, L300-395`).
- AcePanel: tabs Certificate / Account / DNS; columns domain, type, account, associated website,
  issuer, expiry, next renewal, auto renewal; actions issue (streamed over WebSocket), deploy to
  sites, view, modify, delete (`AP/views/cert/IndexView.vue:L60-85`, `AP/views/cert/CertView.vue:L120-380`,
  `AP/api/ws/index.ts` `certObtain`/`certRenew`).
- Armilore: a Websites tab with name, issuer, SAN, expiry and delete (disabled for the panel's own
  certificate) plus a self-signed/PEM create dialog (`AR/pages/websites-page.tsx:L422-480, L587-680`).
  Delete has no confirmation or error handling (`:L465-468`); the success toast says "Create" (`:L247`).

Copy: expiry as "expires in N days" with color thresholds (`AP/views/website/ListView.vue:L190-225`),
a "used by" column (panel, sites), a detail sheet with PEM, fingerprint and download, and a delete
confirmation that lists what uses the certificate.

### 2.5 Files

- 1Panel (`1P/views/host/file-management/index.vue`): closable tabs per directory;
  back/forward/up/refresh/show hidden; breadcrumb with an overflow menu that becomes an editable path
  on click (`:L10-200`); search with "include subdirectories" (`:L200-230`); Create (folder/file),
  Upload/Download (upload, fetch remote URL), recycle bin, terminal at the current path, favorites
  popover, file tools (share list, history), calculate size, mounts with free space, download-task
  badge (`:L240-400`); batch copy, move, compress, permissions and delete with overflow, and a paste bar
  after copy/move (`:L400-500`); rows with icon by extension, inline rename (Enter/Esc), symlink target,
  favorite star on hover, mode link (chmod dialog), owner/group link (chown dialog), persisted column
  chooser and a right-click menu (`:L505-640`, row actions `:L2100-2300`); drag-and-drop upload onto
  the page (`:L1-9, L2380`). The delete dialog explains recycle bin vs permanent and offers "force
  delete" (`1P/views/host/file-management/delete/index.vue:L1-45`). Recycle bin drawer: enable switch,
  clear, batch delete/restore, source path, size, deleted time (`recycle-bin/index.vue:L1-90`). Uploads
  go in 1 MiB chunks with a progress bar (`1P/components/upload/index.vue:L39-60, L425-430`). The editor
  is Monaco with a file tree, tabs, minimap/wrap toggles and history (`code-editor/index.vue:L164-210`).
- AcePanel (`AP/views/file/*.vue`): tabs (middle-click closes), path input, toolbar New (inline
  create), Upload with an active-count badge, Remote Download into a task queue, Task Queue window,
  Terminal at path (PTY modal), Sort, list/grid toggle, Copy/Move then Paste/Cancel, batch Compress,
  Permission and Delete with confirmation (`ToolBar.vue:L1-240`); "Drop files to upload" overlay
  (`IndexView.vue:L100-170`); an editor window that can be minimized and keeps unsaved buffers across
  tab switches (`IndexView.vue:L26-36`); editor toolbar with Save (Ctrl+S), Save All, Refresh with an
  unsaved warning, Search/Replace/Go to line, wrap, minimap, settings, and a status bar with
  line/column, language, encoding (reopen/convert) and indentation
  (`AP/components/file-editor/EditorToolbar.vue`, `EditorStatusBar.vue`).
- Armilore (`AR/pages/files-page.tsx`): up button, editable path input (Enter loads), name filter,
  recovery dialog, create file/folder (`:L179-212`); table name/size/modified with rename and delete
  (`:L214-270`); delete and restore through `window.confirm` (`:L90-102`); a plain `Textarea` editor in
  a dialog with a discard confirmation and a SHA-256 revision check on save (`:L73-76, L139-154, L303-323`).
  Backend limits: 2 MiB text, no upload/download/archives (Armilore README, 文件管理).

Copy (all possible with today's API): breadcrumb that turns into an input on click; sort by
name/size/modified with folders first; Enter opens, F2 renames, Delete deletes; row actions in a
`DropdownMenu` plus a `ContextMenu`; multi-select with batch delete; an `AlertDialog` that says the
item goes to the recovery area and can be restored; a code editor with Ctrl+S, a dirty marker,
language by extension, and a clear message when the revision check fails ("the file changed on disk:
reload or overwrite").

### 2.6 Terminal

- 1Panel: session tabs with an online dot and latency, reconnect per tab, a "+" connection menu
  (local or saved SSH hosts), quick-command cascader, batch input to all sessions, fullscreen, empty
  state (`1P/views/terminal/terminal/index.vue:L1-125`).
- AcePanel: xterm with fit, clipboard, web-links, unicode11 and WebGL addons; sends
  `{ resize, columns, rows }`; Ctrl+wheel font zoom; ResizeObserver fit
  (`AP/components/common/composables/useXterm.ts:L40-115`); session tabs, host manager drawer, SFTP, a
  notice that clipboard paste needs HTTPS (`AP/views/ssh/IndexView.vue:L56, L379-490`); confirmation
  before closing a terminal that still runs a command (`AP/components/common/PtyTerminalModal.vue:L60-95`).
- Armilore (`AR/pages/terminal-page.tsx`): one xterm session over WebSocket, refit on window resize
  only, connection badge, reconnect button (`:L24-83`). The backend is a pipe, not a PTY, so resize and
  full-screen programs do not work (Armilore README, 终端).

Copy now: ResizeObserver instead of the window resize event; colors from CSS tokens; a visible
"pipe mode: no full-screen programs" note; keep the session across navigation (AcePanel marks the
route keep-alive, `AP/views/ssh/route.ts`). With a PTY later: resize protocol, tabs, font zoom.

### 2.7 Cron

- 1Panel list: create, groups, batch enable/disable/delete, import/export; view switch, group
  filter, search, refresh, auto-refresh rate; columns name (opens run history), group (inline
  select), status (click toggles), schedule in words (`transSpecToStr`), retained copies (opens
  backups), last run with a status icon, backup accounts; delete with "also delete backup data"
  (`1P/views/cronjob/cronjob/index.vue:L1-260`).
- 1Panel create/edit (a full page): type select with 13 types (shell, app, website, database,
  directory, log, curl, cut website log, disk clean, snapshot, NTP, IP group sync, clean logs) and
  helper links per type; schedule builder with presets (per month/week/day/hour, every N
  days/hours/minutes/seconds) or custom; several schedules per job; next-run preview from the backend;
  timeout with unit; retries; alerts (`1P/views/cronjob/cronjob/operate/index.vue:L1-200, L800-830, L1472`;
  presets and labels `1P/views/cronjob/cronjob/helper.ts:L4-13, L182-216, L220-234`).
- 1Panel run history: header with job, status, Run, Enable/Disable, Clean; filters date range and
  status; master/detail with runs on the left (stop button for running shell jobs) and start time,
  duration, status and the run's log on the right (`1P/views/cronjob/cronjob/record/index.vue:L1-210, L454`).
- AcePanel: tabs Scheduled Tasks / Panel Tasks; columns name, type tag, enabled switch with per-row
  loading, schedule in words (`CronPreview`), created, updated; actions Run (a PTY window that streams
  the script), Logs (realtime viewer with Clear), Edit, Delete (`AP/views/task/CronView.vue:L1-270`).
  Form: type (shell, backup, log rotation, URL, sync time), name, `CronSelector` (13 presets + custom
  with a sentence preview), retention, process lock, script editor, URL method/headers/body/timeout/
  retries/ignore certificate, backup type/target/storage (`AP/components/common/CronSelector.vue:L52-70`,
  `AP/components/common/CronPreview.vue`, `AP/views/task/CreateModal.vue:L249-480`).
- Armilore (`AR/pages/schedules-page.tsx`): columns name+action, cron, next run, last run (badge with
  output inside `<details>`), actions Run/Edit/Pause/Delete (`:L132-226`); Run and Delete confirm with
  `window.confirm` (`:L89`); Run toasts only the task number (`:L95`); form with name, backup/verify
  tabs, a raw 5-field cron input, retention and a native checkbox for enabled (`:L229-300, L263, L285`);
  polls every 10 s while visible (`:L79-85`).

Copy: a cron builder with presets and a sentence ("every day at 03:00 UTC") like `CronSelector`/
`CronPreview`; the next 3-5 run times before saving (compute in the browser or add an endpoint like
1Panel's); an enabled `Switch` in the row with per-row pending state; Run opens the task log; a run
history tab with a status filter.

### 2.8 Backups

- 1Panel: one reusable backups drawer per resource (app, website, database, container, compose):
  Backup button only while the resource runs, batch delete, refresh; columns file name, status
  (waiting opens the task log), size (lazy), source account, inline description, date; actions
  restore, download, delete; backup/restore dialog with a warning, an archive password and per-type
  options (`1P/components/backup/index.vue:L1-130`). Backup accounts live in Settings.
- AcePanel: one tab per resource type plus Storage; rows grouped by target (latest file with
  children); Download, Restore (pick restore point and target), Delete; creating a backup starts a
  background task (`AP/views/backup/IndexView.vue`, `AP/views/backup/ListView.vue:L1-230`).
- Armilore (`AR/pages/backups-page.tsx`): directory, "Back up now", file/size/time table, a "Check"
  button that verifies SHA-256 and prints the digest in the header (`:L46-114`). Load errors are not
  handled (`:L32-39`). No delete, download or restore (backend; Armilore README, 备份).

Copy: verification result as a row status badge with the digest behind a copy button; grouping by
source; later a per-resource backups sheet reused by Websites and Apps; restore as a confirmed,
logged task.

### 2.9 Firewall

- 1Panel: status card (provider, version, running, start/stop/reset); tabs rules, Docker guard,
  forwarding, settings; toolbar create, delete selected, import/export; filters IPv4/IPv6 and
  accept/deny; columns action (lock icon on protected built-in rules), priority, protocol, IP, port,
  "used by" (the process or app on that port, refreshable), description; changes run as tasks with
  logs (`1P/views/host/firewall/rule/index.vue:L1-300`).
- AcePanel: rule tabs appear only while the firewall runs; "Current firewall: <name>" or a "no
  supported firewall" warning; port rules with an inline accept/drop/reject radio and an "In Use" tag
  that lazily loads the listening processes (`AP/views/firewall/IndexView.vue:L40-62`,
  `AP/views/firewall/RuleView.vue:L40-200`).
- Armilore (`AR/pages/firewall-page.tsx`): backend badge, hint, collapsible raw report per tool, a
  parsed INPUT-rules table (port, policy, source, comment) with no empty state (`:L37-90`).

Copy now: a status card and an empty state that names the tool that was found. Later: port "in use"
info, and rule edits behind a "keep these rules?" countdown that rolls back automatically (Armilore
README roadmap).

### 2.10 Monitor

- 1Panel: a global date-time range with shortcuts and refresh, plus a range picker per chart; load,
  CPU, memory, disk I/O per device and network per interface, all with zoom; tabs monitor, export and
  settings (interval, retention, default NIC/disk) (`1P/views/host/monitor/monitor/index.vue:L1-200`,
  `1P/routers/modules/host.ts`).
- AcePanel: per-chart presets Yesterday/Today/Last 7 days/Custom, debounced requests, load/CPU/memory/
  swap/network/disk I/O charts, top processes, device filter; tabs system, alerts (rules and
  notification channels) and settings (`AP/views/monitor/SystemView.vue:L38-120`,
  `AP/views/monitor/TimeRangePicker.vue`, `AP/views/monitor/AlertView.vue`).
- Armilore (`AR/pages/monitor-page.tsx`): per-core CPU bars, top CPU/memory process tables, threshold
  editor, alert events (`:L85-265`). Loads once and never refreshes (`:L51-71`). History charts exist
  only on the dashboard. The backend can end processes (`AR-BE/router.rs:L28`), but no page calls it.

Copy: move the history chart here with range presets and a refresh-rate selector; process table with
search and a confirmed "End process" action (admin, Linux); inline validation for thresholds
(allowed 10-99); an events filter for "firing".

### 2.11 Logs (operation, login, system)

- 1Panel operation logs: tab strip (operation, login, system, task; website/host/SSH routes too);
  "delete logs" behind a type-to-confirm dialog; filters resource (40+ sources), status, node; search,
  refresh, auto-refresh; columns resource (localized), user (+ API key name), operation text in the
  user's language from the backend (`detailZH`/`detailEN`), node, status with message tooltip, date;
  server pagination (`1P/views/log/operation/index.vue:L1-145, L196-219`, `1P/views/log/router/index.vue`).
- AcePanel: tabs Operation / Database / HTTP / SSH; a shared `LogTable` with date (from available log
  dates), level, row limit 100-1000, search, refresh and a Clean popover that deletes logs on and
  before a chosen date; virtual scroll (`AP/views/log/LogTable.vue`, `AP/views/log/CleanPopover.vue`).
  Operation rows show a type label, operator (`System` for background jobs), message and an
  "N fields" popover with structured details (`AP/views/log/OperationLog.vue:L24-140`).
- Armilore (`AR/pages/logs-page.tsx`): the latest 120 operations (backend `LIMIT 120`,
  `AR-BE/handlers/ops.rs:L400`); columns time, actor, resource, action, target, IP, status as raw
  values; no filters; load errors swallowed (`:L31-37`).

Copy: filters (resource, status, actor, date range), search, pagination, localized action names (map
`resource.action` to a message key, fall back to the raw value), a details popover, and a login
history tab once the backend records logins (today only `login_failures` rows exist,
`AR-BE/handlers/auth.rs:L57-62`).

### 2.12 Settings (panel, security, safe entrance, MFA, API, about/upgrade)

- 1Panel Panel tab: theme light/dark/auto, menu tabs, watermark, panel name, language, session
  timeout, default access address, proxy, developer mode, hidden menus, cache, runtime environment
  (`1P/views/setting/panel/index.vue:L9-185`).
- 1Panel Safe tab: every value is shown read-only with a "Set" button that opens a small drawer for
  that one value: panel port, bind address, safe entrance, unauthenticated response, allowed IPs, bind
  domain, panel SSL, password expiry, password complexity (`1P/views/setting/safe/index.vue:L10-170`).
  Port change: validate, confirm "you will be redirected", then open the new URL
  (`1P/views/setting/safe/port/index.vue:L40-70`). Entrance: random generator and
  `^[A-Za-z0-9]{5,116}$` validation (`1P/views/setting/safe/entrance/index.vue:L1-60`).
- 1Panel MFA (user drawer): QR, secret with a copy button, title, interval, code; passkeys require a
  bound domain and HTTPS and show a checklist (`1P/layout/components/Sidebar/components/user-info/index.vue:L60-245`).
- 1Panel API keys: name, description, IP allowlist or "any IP", trusted proxies, signature window,
  expiry that must be in the future, "allow app binding" (`1P/components/api-key-management/editor.vue:L58-130, L211`).
- 1Panel About: version, update check with release notes, links (`1P/views/setting/about/index.vue`,
  `1P/components/system-upgrade/index.vue:L60-110`).
- AcePanel: tabs Basic / Safe / User with one Save for Basic and Safe; a help tooltip on every field;
  HTTPS mode select (off, ACME, self-signed, custom) whose "Refresh/Regenerate certificate" button
  stays disabled until HTTPS changes are saved; after a save that needs a restart it shows "Panel is
  restarting, page will refresh in 5 seconds" and redirects to the new scheme, port and entrance
  (`AP/views/setting/IndexView.vue:L25-100, L140-160`, `AP/views/setting/SettingSafe.vue:L40-200`).
  Users: inline username/email, a 2FA switch (enabling opens the QR modal), access tokens, passkeys,
  change password, delete (`AP/views/setting/SettingUser.vue`). Tokens: IP list and expiry (default one
  year); a new token appears once in a warning dialog with a masked field and copy
  (`AP/views/setting/TokenModal.vue:L20-24, L125-140`).
- Armilore (`AR/pages/settings-page.tsx`): admin tabs General/Access/Members/Tokens, others
  General/Account (`:L163-166, L292-300`); General: theme, accent, language (`:L311-375`); Access: HTTPS
  switch, listen, entrance, bind domain, regenerate self-signed certificate (`:L389-465`); password +
  TOTP card (`:L225-295`); members (delete only) and tokens (revoke) with create dialogs (`:L468-690`).
  Saving access shows "saved, restart required" and nothing else (`:L168-182`). Regenerate, member
  delete and token revoke have no confirmation (`:L184-192, L499-502, L559-562`); member and token
  creation have no error handling (`:L606-612, L669-678`). For non-admins the loader fills access
  fields with invented defaults (`:L141-154`).

Copy: per-setting drawers or a dirty-aware form with one Save; a confirmation that names the new URL
for port/entrance/TLS changes and offers to open it; validation for entrance and listen; MFA with the
secret visible and copyable and an `InputOTP` for the code; tokens with expiry and a "shown once"
warning; an About tab that reflects `has_update`.

### 2.13 Databases and containers (brief)

- 1Panel databases: one tab per engine with a local/remote server selector, create, connection info,
  users and permissions, load from remote, manage, backups/restore per database, and "go install" when
  the engine is missing (`1P/views/database/mysql/index.vue:L30-250, L680-720`).
- AcePanel databases: one tab per installed engine plus User and Server; create database/user/server,
  phpMyAdmin/pgAdmin shortcuts, search (`AP/views/database/IndexView.vue:L115-195`). Servers table:
  masked password with copy, host, comment, valid/invalid status with an error popover, actions
  terminal, sync, modify, delete (`AP/views/database/ServerList.vue:L55-230`).
- 1Panel containers: state chips with counts, create, import, prune, check image updates,
  include/exclude App Store containers, column chooser; status with a start/stop/restart/kill/pause/
  unpause menu; resource usage; IP; ports (`1P/views/container/container/index.vue:L1-250`).
- AcePanel containers: tabs Containers/Compose/Images/Networks/Volumes; columns name, status, image,
  host→container ports, running status, actions start/stop/restart/pause/resume
  (`AP/views/container/IndexView.vue:L31-35`, `AP/views/container/ContainerView.vue:L38-280`).
- Armilore: DB profiles with create and an unconfirmed delete (`AR/pages/databases-page.tsx:L130-136`);
  switching the engine keeps port 5432 and user `postgres` (`:L44-50, L161-166`); all dialog fields are
  placeholder-only (`:L149-190`). Containers: read-only `docker ps -a` table with rows keyed by index
  (`AR/pages/containers-page.tsx:L59`), errors swallowed (`:L28`), no refresh.

Copy now: engine-driven defaults (5432/3306/6379), labeled fields, masked password; later "test
connection" with a status column. Containers: state filter chips, a refresh button, stable row keys.

### 2.14 Tasks

- 1Panel: task drawer opened from the sidebar footer, filtered to "Executing" by default, status
  filter, refresh, auto-refresh 5 s; columns name, status (error tooltip), log link, date; the log view
  tails (`1P/components/task-list/index.vue:L1-60, L84`).
- AcePanel: the header icon spins while tasks run and opens a draggable, minimizable window with the
  task list (status tags, Cancel for active ones) and a realtime log of the selected or running task
  (`AP/layouts/header/components/TaskStatus.vue`, `AP/components/common/TaskWindow.vue:L20-125`). Tasks
  page: running tasks cannot be selected for deletion, Cancel asks first, Logs opens a viewer with
  Clear (`AP/views/task/TaskView.vue:L28-140`).
- Armilore (`AR/pages/tasks-page.tsx`): latest 100 tasks (`AR-BE/handlers/apps.rs:L113`), polling every
  5 s while visible, raw status text, an output dialog that updates while open (`:L35-53, L84-95, L113-122`).
  Output exists only after the task ends (`AR-BE/handlers/apps.rs:L259`).

---

## 3. Reusable components and patterns

For each pattern: the references, Armilore today, and how to build it with React 19 and shadcn/ui
(Radix). All shadcn components named here are in the registry (https://ui.shadcn.com/docs/components):
Alert Dialog, Sheet, Data Table guide, Pagination, Scroll Area, Checkbox, Popover, Select, Skeleton,
Progress, Empty, Spinner, Field, Input Group, Button Group, Input OTP, Context Menu, Breadcrumb,
Toggle, Toggle Group, Calendar/Date Picker, Collapsible, Resizable, Hover Card. Follow web README
"Components" when adding them: no `--overwrite`, re-apply the density tokens, import `cn` from
`@/lib/utils`.

### 3.1 Table with pagination, search and batch selection

References:

- 1Panel `ComplexTable`: page sizes 5-500 with the chosen size remembered
  (`1P/components/table/complex/ComplexTable.vue:L196-240`), a footer slot for batch actions on the
  selection (`:L128-131`), a right-click row menu (`:L148-160`), table/card view switch for mobile
  (`:L1-125`), column visibility persisted per table in localStorage (`1P/components/table/Table.ts:L60-200`),
  row actions that show two buttons and fold the rest into "More" (`1P/components/table/TableOperations.vue`),
  search that fires on Enter, blur or clear (`1P/components/table/TableSearch.vue`), a refresh button and
  an auto-refresh selector (`1P/components/table/TableSetting.vue`).
- AcePanel: `usePagedTable` for server pages `{ total, items }` (`AP/components/system/composables/usePagedTable.ts:L14-24`),
  `useTablePagination` (sizes 20/50/100/200, simple mode on mobile; `useTablePagination.ts`),
  `useBulkDelete` (`Promise.allSettled`, clears the selection, refreshes, toasts success only if
  everything succeeded; `useBulkDelete.ts`), per-row loading sets for switches and inline edits
  (`AP/views/website/ListView.vue:L349-400`), debounced search (`:L345`).
- Armilore: plain `Table` with an empty row; no sorting, pagination or selection (every page in `AR/pages/`).

Build in Armilore:

- `components/data-table/` with `DataTable`, `DataTableToolbar`, `DataTablePagination`,
  `DataTableViewOptions`, `DataTableBulkBar`, following the shadcn Data Table guide (TanStack Table;
  the current guide targets TanStack Table v9 with `tableFeatures()`/`useTable`, see
  https://ui.shadcn.com/docs/components/data-table; pin the version you install and follow its API).
- Toolbar: debounced global filter `Input`; facet filters as a `DropdownMenu` with
  `DropdownMenuCheckboxItem`, or a `ToggleGroup` for two to four states; refresh button.
- Header sorting; column visibility persisted by a `tableId` key; `Checkbox` selection with a sticky
  bulk bar ("3 selected · Delete · Clear"); pagination footer with a page-size `Select`.
- States: `Skeleton` rows until the first response, `Empty` with an optional primary action, an error
  row with Retry.
- Client-side mode now (the backend returns full arrays); `manualPagination`/`manualFiltering` once
  the backend returns `{ items, total }`.
- Row actions: up to two inline `Button`s, the rest in a `DropdownMenu`; `ContextMenu` for files.
- Per-row pending state as a `Set` of `${id}:${action}` (AcePanel style). Websites already has a
  single-busy version (`AR/pages/websites-page.tsx:L116-117`).

### 3.2 Log viewer with polling or streaming

References:

- 1Panel `LogFile`: reads 500 lines per request by line number; a "watch" checkbox polls every 3 s;
  scrolling up loads older pages; keeps at most 3000 lines; virtual rows; highlighting by log type;
  download; stops when the last line ends with a stop marker such as `[TASK-END]` or when the task is no
  longer executing (`1P/components/log/file/index.vue:L119-130, L138, L236-262, L277-300, L376-400`). Task
  logs come from `/logs/tasks/read` with `{ page, pageSize, latest, taskID }` and return
  `{ lines, total, totalLines, end, path, taskStatus }` (`1P/api/modules/log.ts`, `log/file/index.vue:L285-300`).
- AcePanel `RealtimeLog`: first screen from an HTTP tail, then a WebSocket follow from the same byte
  offset, reconnect on a timer, at most 5000 lines, ANSI colors (Anser, incl. 256-color and
  truecolor), virtualization with measured heights for wrapped lines, follow mode with a "new lines"
  counter, jump to top/bottom, search with previous/next over loaded lines, wrap toggle, copy all, font
  size, fullscreen and a connection status dot (`AP/components/common/RealtimeLog.vue:L37-60, L297-345, L404, L611-690`).
  Sources: file path, journald service or container.

Build in Armilore (`components/log-viewer.tsx`):

- Props: `source` (start with `{ kind: 'task', id }`), `follow`, `height`.
- Append-only buffer capped near 5000 lines; windowed rendering (TanStack Virtual, or fixed-height
  rows); a plain overflow container, or `ScrollArea` with its viewport ref (virtualization needs the
  real scroll element).
- Toolbar in a `ButtonGroup`: Follow (`Toggle`), Wrap, Search (`Popover` + `Input`), Copy all,
  Download, Fullscreen; status text "running · 12 s".
- ANSI: `anser` or `ansi-to-html` after escaping, or a read-only xterm.js instance, which Armilore
  already ships (`web/package.json` has `@xterm/xterm`) and which handles ANSI and long output; search
  with `@xterm/addon-search`.
- Transport: poll `GET /tasks/{id}/log?offset=N` every 1-2 s while running and stop when `done`; a
  WebSocket follow can come later. Backend needs are in 4.3.

### 3.3 Code editor for config files

References:

- 1Panel: CodeMirror 6 for config editors (nginx, yaml, shell, dockerfile, javascript, json; one-dark
  theme; Tab indents; Mod-/ toggles comments; `readonly` and `disabled` props; height from the
  viewport) (`1P/components/codemirror-pro/index.vue`, nginx mode in `1P/components/codemirror-pro/nginx.ts`);
  Monaco for the file manager (`1P/views/host/file-management/code-editor/index.vue:L164-210`, `1P/utils/monaco.ts`).
- AcePanel: Monaco everywhere: `CommonEditor` (language, dark-mode theme, read-only, automatic layout;
  `AP/components/common/CommonEditor.vue:L33-60`), `DiffEditor`, and the full file editor (`AP/components/file-editor/*`).
- Armilore: `Textarea` for files (`AR/pages/files-page.tsx:L303-323`) and `<pre>` for the nginx preview
  (`AR/pages/websites-page.tsx:L574-585`).

Build in Armilore: CodeMirror 6 (`@codemirror/view`, `state`, `commands`, `language`, and
`@codemirror/legacy-modes` for nginx, shell, yaml and properties) in `components/code-editor.tsx`,
loaded with `React.lazy`. Reasons: a fraction of Monaco's size, no web-worker setup in Vite, styling
through CSS variables so it follows Armilore's tokens, and enough for nginx and shell. Keep Monaco in
mind only for a future IDE-style file editor. API: `value`, `onChange`, `language`, `readOnly`, `height`,
`onSave` (Ctrl/Cmd+S), dirty flag, wrap toggle. Add `@codemirror/merge` for a before/after diff of the
rendered site config before apply (both references diff before applying:
`1P/views/app-store/installed/upgrade/diff/index.vue`, `AP/components/common/DiffEditor.vue`).

### 3.4 Drawer vs dialog usage

References:

- 1Panel: `DrawerPro` for create/edit forms, details, install/upgrade, a resource's backups, recycle
  bin, the task center and even single-setting editors; sizes small 30%, normal 40%, large 50%, 60% and
  full; fullscreen toggle; back-arrow header; optional confirmation before closing
  (`1P/components/drawer-pro/index.vue:L1-170`). `DialogPro` for confirmations, short forms, deletes and
  task logs.
- AcePanel: `AppModal` sizes sm 640px, md 60vw, lg 70vw, full 90vw, full width on mobile
  (`AP/components/system/AppModal.vue`); draggable, minimizable windows for long-running work (task
  window, file editor) (`AP/components/common/TaskWindow.vue`, `AP/views/file/IndexView.vue:L26-36`).
- Armilore: `Dialog` only (540 px by default) for every form, preview and editor (`AR/components/ui/dialog.tsx:L44-50`).

Rule of thumb for Armilore:

- `AlertDialog` for every confirmation. No `window.confirm`.
- `Dialog` for short forms (five fields or fewer), previews, and results that must be read (a token shown once).
- `Sheet` from the right (sm 400 px, md 560 px, lg 720 px; full width on mobile) for long forms
  (website create/edit, app install with many fields, cron job), object details (app detail), lists
  scoped to one object (a site's backups) and the task center.
- A route for objects with several setting groups (website detail).
- Unsaved changes: intercept `onOpenChange(false)` and ask, as the file editor already does
  (`AR/pages/files-page.tsx:L73-76`).

### 3.5 Status badges

References:

- 1Panel `Status`: lowercases the status and maps about 45 names to five colors (running/success/
  enable → success; stopped/failed/exited → danger; paused/removing/partial → warning;
  canceled/unknown → info), labels from `commons.status.<status>`, a spinner for transitional states
  (installing, upgrading, applying, waiting, executing, …), a tooltip with the error message, and an
  optional button mode that starts or stops the resource (`1P/components/status/index.vue:L1-170`).
- AcePanel: a small typed map per domain, e.g. task status → label and tag type
  (`AP/components/common/TaskWindow.vue:L22-31`), app status (`AP/views/app/composables/useAppColumns.ts:L14-19`).
- Armilore: a ternary per page and the raw English value as the label: `{tk.status}`
  (`AR/pages/tasks-page.tsx:L84-95`), `{task.status}` (`AR/pages/dashboard-page.tsx:L675-700`),
  `{row.last_status}` (`AR/pages/schedules-page.tsx:L165-178`), `{l.status}` (`AR/pages/logs-page.tsx:L72-76`),
  container status (`AR/pages/containers-page.tsx:L60-66`).

Build: `components/status-badge.tsx` with one `STATUS_META: Record<string, { variant; labelKey: MessageKey; busy?: boolean }>`
for the whole app; props `status`, `message?` (shown in a `Tooltip`), `fallback` (raw value). Busy
states render `Loader2` with `animate-spin` (or shadcn `Spinner`). Add a `status.*` locale namespace.

### 3.6 Task progress

References:

- 1Panel: the client creates the task ID before calling the API, so the log dialog opens immediately
  (`1P/views/app-store/detail/install/index.vue:L104-120`; uninstall `installed/delete/index.vue:L100-127`);
  a task center drawer (`1P/components/task-list/index.vue`); the running-task count on the sidebar,
  refreshed on events (`1P/layout/components/Sidebar/components/Collapse.vue:L120-125, L256`); tasks
  carry `currentStep`, `progressCurrent`, `progressTotal`, `progressPercent`, `progressMessage`
  (`1P/api/interface/log.ts`, `Log.Task`).
- AcePanel: header indicator and task window; a task store that tracks file-operation tasks and
  survives reloads (`AP/stores/modules/task-queue/index.ts:L1-47`); the same "Task submitted, check
  the progress in background tasks" toast across features (`AP/views/app/VersionModal.vue:L71`,
  `AP/views/backup/ListView.vue:L170-190`).
- Armilore: `waitForTask` polls `GET /tasks/{id}` every second for up to 31 minutes
  (`AR/lib/app-catalog.ts:L79-112`); the app dialog stays open and refuses to close meanwhile
  (`AR/pages/apps-page.tsx:L167-173`); the result is a toast.

Build in Armilore:

- `contexts/task-center-context.ts`, `providers/task-center-provider.tsx`, `hooks/use-task-center.ts`
  (web README's three-way split). API: `track(taskId, label)`; the provider polls only while something
  runs, pauses while hidden, and on completion toasts with a "View log" action (sonner supports actions).
- A header button with a running-count `Badge` next to refresh (`AR/components/layout/app-header.tsx:L87-89`)
  that opens a `Sheet` with recent tasks (`StatusBadge`) and the `LogViewer` for the selected one.
- `Progress` when the backend reports progress; otherwise a spinner and elapsed time.

### 3.7 Copy to clipboard

References: 1Panel `copyText` uses `vue-clipboard3` (with an `execCommand` fallback) and reports
success or failure (`1P/utils/clipboard.ts`, `1P/components/copy-button/index.vue`); AcePanel uses
`@vavt/copy2clipboard` (`AP/views/website/ListView.vue:L104`) and tells users that terminal paste
needs HTTPS (`AP/views/ssh/IndexView.vue:L56`).

Armilore calls `navigator.clipboard?.writeText(...)` and then toasts success unconditionally
(`AR/pages/dashboard-page.tsx:L556-562`, `AR/pages/mcp-page.tsx:L107-111, L220-224`,
`AR/pages/settings-page.tsx:L640-644`). `navigator.clipboard` exists only in secure contexts, so on
`http://<ip>:<port>` (`--dev`, or TLS switched off in Access settings) nothing is copied while the toast
says "Copied". That includes the one-time API token and MCP key.

Build: `lib/clipboard.ts` `copyText(text): Promise<boolean>` (Clipboard API when `window.isSecureContext`,
otherwise a hidden `textarea` + `document.execCommand('copy')`), and `components/copy-button.tsx` (icon
button, `Tooltip`, check icon for about 1.5 s, an error toast that asks the user to select and copy
manually).

### 3.8 Confirm-with-input for destructive actions

References:

- 1Panel: `OpDialog` (warning, list of affected names, runs the API itself, stays open on failure;
  `1P/components/del-dialog/index.vue`); `ConfirmDialog` that requires typing an exact phrase
  (`1P/components/confirm-dialog/index.vue:L1-20`), used for clearing logs
  (`1P/views/log/operation/index.vue:L143, L219`); delete dialogs that require typing the website or app
  name (`1P/views/website/website/delete/index.vue:L34-47`, `1P/views/app-store/installed/delete/index.vue:L34-46`);
  `1P/components/delete-confirm-footer/index.vue`.
- AcePanel: a popconfirm `ConfirmDialog` with types normal/danger/delete and an optional countdown that
  keeps the button disabled for N seconds; its pending state shows on the trigger button
  (`AP/components/system/ConfirmDialog.vue:L1-90`). `useConfirm()` returns a Promise; while the request
  runs the dialog cannot be cancelled or closed, and on failure it is restored so the user can retry
  (`AP/components/system/composables/useConfirm.ts:L26-112`).

Build: `components/confirm-dialog.tsx` on `AlertDialog` plus `hooks/use-confirm.ts` (imperative,
returns `Promise<boolean>`). Props: `title`, `description`, `items?: string[]` (names being affected),
`options?: { key, label, hint, default }[]` (checkboxes such as "also delete site directory"),
`confirmText?: string` (type to confirm; trimmed, case-sensitive), `countdown?: number`, `destructive?`,
`onConfirm?: () => Promise<void>` (Spinner on the button, Cancel disabled, dialog stays open with the
error shown inline if it fails). Use type-to-confirm for uninstall, website delete, log clearing and
entrance/port changes; a countdown for bulk deletes; a plain confirm elsewhere.

### 3.9 API client layer (errors, global loading, auth expiry)

References:

- 1Panel (axios): the request interceptor adds `Accept-Language`, the node header and a CSRF token for
  non-GET requests (`1P/api/index.ts:L33-75`). The response interceptor clears state and redirects to
  the entrance on auth codes (`1P/utils/auth-response.ts:L32-58`), toasts RBAC errors, shows the global
  overlay for the "global loading" code (`1P/api/index.ts:L109-116`), toasts business errors unless
  `skipErrorMessage` or `errorMessageMode: 'manual'` (`:L118-131`), and localizes timeouts and
  403/500/502 (`:L133-165`, `1P/api/helper/check-status.ts`). Pending requests are cancelled on
  navigation (`1P/routers/index.ts`, `axiosCanceler.removeAllPending()`); only one toast is visible at a
  time (`1P/utils/message.ts:L4-8`).
- AcePanel (Alova): non-200 responses with 422 become a toast; anything else except 401/418 opens an
  error dialog; `meta.noAlert` opts out; 401 logs out; 418 refreshes the session; network errors are
  translated; pages never write `onError` (`AP/utils/http/index.ts:L19-71`, `AP/utils/http/helpers.ts`,
  AcePanel AGENTS.md front-end conventions). The auth guard keeps `?redirect=` (`AP/router/guard/auth-guard.ts:L41-57`).
- Armilore (`AR/lib/api.ts`): a `fetch` wrapper for the `{ ok, data, error }` envelope with a `silent`
  flag and a pending counter that drives a progress bar after 160 ms (`:L27-40, L50-85`,
  `AR/hooks/use-request-progress.ts:L6`); it throws `ApiRequestError(status, message)` (`:L42-48`). No
  401 handling (the session is read once at startup, `AR/providers/auth-provider.tsx:L10-23`), no
  timeout or abort, no `Accept-Language`. About 30 call sites use `toast.error(String(err))`, which
  prints "Error: authentication required" because `ApiRequestError` keeps the default `name`.

Build in Armilore:

1. `ApiRequestError`: set `name`, add `code?: string` and `fields?: Record<string, string>`; export
   `errorMessage(err, t)` that prefers a translated code, then the server message, then a generic text.
   Turn network failures and timeouts into localized messages. Websites already has a local
   `errorMessage` helper to start from (`AR/pages/websites-page.tsx:L84-86`).
2. An `onUnauthorized` hook registered by `AuthProvider`: on 401 clear the session and navigate to
   `/login` with the current location in router state; `LoginPage` returns there after sign-in. On 403
   use the existing `auth.adminRequired` message.
3. `AbortSignal` support and a default timeout; abort on unmount instead of `aliveRef` checks
   (`AR/pages/apps-page.tsx:L40, L70-75`).
4. Send `Accept-Language: <locale>` so the backend can localize later.
5. Data fetching: adopt TanStack Query (`useQuery` with `refetchInterval`, `useMutation` with
   invalidation, a `QueryCache`/`MutationCache` `onError` that toasts through `errorMessage`). It covers
   caching, polling that pauses in background tabs, retries and pending flags that every page now
   writes by hand. Cost: one dependency and a per-page migration. Alternative: small in-house
   `useApi`/`useMutation`/`usePolling` hooks; fewer dependencies, more code to maintain. Either way keep
   the default error toast in one place (AcePanel's "no per-call onError" rule).

### 3.10 Polling

References: 1Panel's per-table refresh menu (off/5/10/30/60/120/300 s) remembered per page and stopped
when the page is deactivated (`1P/components/table/TableSetting.vue`); refresh at 0, 3 and 15 s after an
action (`1P/views/app-store/installed/index.vue:L300-312`); AcePanel `useAutoRequest(..., { pollingTime: 3000 })`
for the task indicator (`AP/layouts/header/components/TaskStatus.vue:L9-12`) and the health banner;
AcePanel pauses dashboard polling during a restart (`AP/views/home/IndexView.vue:L343-365`).

Armilore: hand-written intervals. Tasks and Schedules skip work while `document.hidden`
(`AR/pages/tasks-page.tsx:L46-50`, `AR/pages/schedules-page.tsx:L79-85`); the dashboard does not
(`AR/pages/dashboard-page.tsx:L201-205`); Monitor, System, Containers and Firewall load once.

Build: `usePolling(fn, intervalMs, { enabled, pauseWhenHidden: true, immediate: true })` (or TanStack
Query `refetchInterval` with `refetchIntervalInBackground: false`), a `RefreshRateSelect` (`Select`:
off/5/10/30/60 s, persisted per page) for Monitor, Tasks, Logs and Containers, and no polling when
nothing is running.

### 3.11 Forms and validation

References: 1Panel named rules (`Rules.requiredInput`, `Rules.port`, `checkNumberRange`) per field,
scroll to the first error, sections that open when they contain an error (`1P/global/form-rules.ts`,
`1P/views/app-store/detail/form/index.vue:L19-23`); AcePanel per-field validators
(`AP/views/app/TemplateDeployModal.vue:L70-100`) and 422 responses shown with the server message.

Armilore: checks that toast or set a single error string (`AR/pages/apps-page.tsx:L239-256`,
`AR/pages/settings-page.tsx:L194-198`, `AR/pages/files-page.tsx:L156-160`); several dialogs submit with
no validation (`AR/pages/nodes-page.tsx:L53-62`, `AR/pages/settings-page.tsx:L606-612`); many inputs have
a placeholder and no label (`AR/pages/nodes-page.tsx:L118-145`, `AR/pages/databases-page.tsx:L149-190`).

Build: shadcn `Field` (`FieldLabel`, `FieldDescription`, `FieldError`, `aria-invalid`) for markup.
React Hook Form + Zod for forms with more than three fields or cross-field rules (shadcn's documented
approach, https://ui.shadcn.com/docs/forms/react-hook-form); the manifest-driven app form can use RHF
`rules` built from `required` and `pattern` without Zod. Shared validators in `lib/validators.ts`:
domain (mirror the backend's rules), port 1-65535, upstream URL, five-field cron, entrance pattern,
`host:port` listen. Map server `fields` errors onto inputs once the backend sends them.

### 3.12 i18n approach

References:

- 1Panel: vue-i18n with 12 locales loaded on demand through dynamic `import()` (`1P/lang/index.ts:L1-60`);
  positional placeholders; `Accept-Language` on every request (`1P/api/index.ts:L39`); operation log
  text comes from the backend in both languages (`1P/views/log/operation/index.vue:L115-120`). Each
  locale file is about 8000 lines (`1P/lang/modules/*.ts`).
- AcePanel: gettext with English source strings (`$gettext('English text')`, `%{name}` placeholders),
  Crowdin-managed `translations.json`, dynamic titles registered as literals for the extractor
  (`AP/utils/gettext/index.ts`, `AP/locales/menu.ts`); backend messages translated server-side with
  `t.Get` (AcePanel AGENTS.md); the locale comes from the panel setting at startup (`AP/main.ts:L20-33`).
- Armilore: typed keys with compile-time parity between zh-CN, zh-TW and en (`AR/lib/i18n.ts:L17-40`,
  web README "Internationalization"), all bundled. Gaps: enum values shown raw (3.5); backend errors in
  English; success toasts that reuse button labels ("Create", "Save") as messages
  (`AR/pages/websites-page.tsx:L247`, `AR/pages/nodes-page.tsx:L56`); fixed `YYYY-MM-DD HH:mm:ss`
  timestamps (`AR/lib/format.ts:L34-40`).
- Doc drift: Armilore README says several screens hard-code Chinese. A search for CJK characters
  outside `AR/locales/` finds only the per-locale uptime units (`AR/lib/format.ts:L16-17`) and the
  language names (`AR/lib/i18n.ts:L10-11`).

Keep the typed-key system; it is stricter than both references. Add `status.*` and `log.action.*`
namespaces and real result messages ("Website created"), send `Accept-Language`, map backend error codes
to keys, and use `Intl.DateTimeFormat`/`Intl.RelativeTimeFormat` for "3 minutes ago" and "expires in
12 days". Lazy-load locale bundles only when the dictionaries reach a few thousand keys.

### 3.13 Theme

References: 1Panel theme light/dark/auto, primary color, watermark and logo
(`1P/views/setting/panel/index.vue:L9-40`, `1P/views/setting/panel/theme-color/index.vue`); AcePanel's
dark flag synced to `<html class="dark">`, design tokens and mobile overrides
(`AP/stores/modules/theme/index.ts`, `AP/design/tokens.ts`).

Armilore: light/dark and five accents in localStorage (`AR/providers/theme-provider.tsx`,
`AR/contexts/theme-context.ts`); terminal and chart colors hard-coded (`AR/pages/terminal-page.tsx:L27-34`,
`AR/pages/dashboard-page.tsx:L215-217`, allowed by web README). Add a "System" option driven by
`matchMedia('(prefers-color-scheme: dark)')`, and let chart, terminal and editor colors read CSS
variables so they follow the accent.

### 3.14 Empty, loading and read-only states

- Empty with a next step: 1Panel masks a list with "install OpenResty" (`1P/views/website/website/index.vue:L318-335`);
  AcePanel's route guard sends users to the App Store (`AP/router/guard/app-install-guard.ts`).
  Armilore shows "No data" everywhere (`common.empty`). Use shadcn `Empty` with an icon, title,
  description and an action ("Create site", "Install Nginx").
- Loading: Armilore's global progress bar is good (`AR/components/layout/app-layout.tsx:L46-52`), but
  tables start from `[]`, so "No data" flashes before the first response. Use `Skeleton` rows until it
  arrives.
- Read-only: Armilore explains read-only mode with alerts and disabled controls with titles
  (`AR/pages/apps-page.tsx:L323-328`, `AR/pages/websites-page.tsx:L260-265`, `AR/pages/monitor-page.tsx:L176-185`).
  Keep it. It is clearer than both references, which mostly hide controls with permission directives
  (`v-permission` throughout 1Panel views).

### 3.15 Mapping summary

| Pattern               | shadcn / library                                                                    | Armilore file                                          |
| --------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------ |
| Data table            | Table + TanStack Table, Checkbox, DropdownMenu, Select, Pagination, Skeleton, Empty | `components/data-table/*`                              |
| Log viewer            | ButtonGroup, Toggle, Popover, Input, ScrollArea or plain div; xterm.js or anser; TanStack Virtual | `components/log-viewer.tsx`                |
| Code editor           | CodeMirror 6 (lazy), `@codemirror/merge` for diff                                   | `components/code-editor.tsx`                           |
| Long form / detail    | Sheet, Field, React Hook Form + Zod                                                 | `components/form-sheet.tsx` (optional wrapper)         |
| Confirmation          | AlertDialog, Input, Checkbox, Spinner                                               | `components/confirm-dialog.tsx`, `hooks/use-confirm.ts` |
| Status                | Badge, Tooltip, Spinner                                                             | `components/status-badge.tsx`                          |
| Task center           | Sheet, Badge, Progress, sonner actions                                              | `providers/task-center-provider.tsx` + context + hook  |
| Copy                  | Button, Tooltip                                                                     | `lib/clipboard.ts`, `components/copy-button.tsx`       |
| Async button          | Button + Spinner                                                                    | `components/async-button.tsx` or `hooks/use-async-action.ts` |
| Cron builder          | Select, Input, ToggleGroup                                                          | `components/cron-input.tsx`                            |
| MFA code              | Input OTP                                                                           | login page, Account tab                                |
| Path bar              | Breadcrumb, Input                                                                   | `components/path-bar.tsx`                              |
| Refresh rate          | Select                                                                              | `components/refresh-rate-select.tsx`                   |
| Notices               | Alert                                                                               | `components/health-notices.tsx`                        |

---

## 4. Gap analysis vs Armilore

### 4.1 Cross-cutting gaps

1. Deletes without any confirmation: website (`AR/pages/websites-page.tsx:L211-222`), certificate
   (`:L465-468`), member (`AR/pages/settings-page.tsx:L499-502`), token (`:L559-562`), node
   (`AR/pages/nodes-page.tsx:L102-105`), DB profile (`AR/pages/databases-page.tsx:L133-136`), MCP key
   (`AR/pages/mcp-page.tsx:L163-166`). Others use `window.confirm` (`AR/pages/apps-page.tsx:L212, L251`,
   `AR/pages/files-page.tsx:L74, L91`, `AR/pages/schedules-page.tsx:L89`).
2. Unhandled promise rejections (no try/catch, no toast): the deletes above except websites, plus
   member and token creation (`AR/pages/settings-page.tsx:L606-612, L669-678`), MCP toggle and key
   creation (`AR/pages/mcp-page.tsx:L74-91`), node creation (`AR/pages/nodes-page.tsx:L53-62`) and the
   backups load (`AR/pages/backups-page.tsx:L32-39`).
3. Error text prefixed with "Error:" from `toast.error(String(err))` (3.9).
4. No reaction to an expired or revoked session (3.9).
5. Clipboard broken on HTTP while reporting success (3.7).
6. Status and enum values shown raw (3.5).
7. Tabs not in the URL; broken `/apps?focus=` link (1.3).
8. Most mutation buttons show no pending state, so double submits are possible: access save, cert
   regeneration (`AR/pages/settings-page.tsx:L168-192`), memo save (`AR/pages/dashboard-page.tsx:L400-410`),
   threshold save (`AR/pages/monitor-page.tsx:L73-81`), MCP toggle.
9. Silent load failures: `.catch(() => {})` on Logs, System and Containers (`AR/pages/logs-page.tsx:L36`,
   `AR/pages/system-page.tsx:L37`, `AR/pages/containers-page.tsx:L28`) leave a "No data" table.
10. "No data" flashes before the first response on every table.

### 4.2 Per page: gaps and what already works

| Page | Gaps | Already good |
| ---- | ---- | ------------ |
| Dashboard `AR/pages/dashboard-page.tsx` | Polls while hidden (`:L201-205`); `loadOverview` depends on `memoDirty`, so typing in the memo restarts polling with a visible request (`:L187-205`); quick-app link ignored (`:L635`); copy fails on HTTP (`:L556-562`); raw task status (`:L675-700`); no security/health notices. | Chart created once and updated in place (`:L211, L328`); KPI tiles link to pages and hide admin-only ones (`:L348-394`); read-only memo notice; IP masking. |
| App Store `AR/pages/apps-page.tsx` | Dialog locked for up to 31 min during a task (`:L167-173`, `AR/lib/app-catalog.ts:L79-84`); no output or progress; `window.confirm(label)` for destructive actions (`:L212, L251`); success toasts reuse labels ("Pin to home", "Save") (`:L113`); sort saves every move with no rollback (`:L119-149`); no Updates tab, detail or `pattern` check; `state` unused; no deep link. Capability cards: one-click install without confirmation, "Install" on installed packages, no context when a form is needed (`AR/components/capability-apps-card.tsx:L55-128`). | Typed fields with localized labels/hints, required checks, version defaults (`:L207-256`); admin gating with explanations (`:L323-328`); cancellation-safe bounded polling (`AR/lib/app-catalog.ts:L87-112`); drag plus up/down sorting. |
| Websites `AR/pages/websites-page.tsx` | Delete without confirmation; no edit UI though the backend supports it (2.3); no search, remark or site URL; preview is a `<pre>` (`:L574-585`); apply errors clipped in a cell (`:L347-351`); no Nginx status or call to action; no domain/upstream validation before submit (`:L145-171`). | Apply status model with error text and applied time (`:L75-82, L318-352`); one action at a time so reloads cannot race (`:L116-117`); disabled engine select with an explanation; "saved but apply failed" distinguished (`:L161`). |
| Certificates (Websites tab) | Unconfirmed, unhandled delete (`:L465-468`); success toast "Create" (`:L247`); no expiry countdown or "used by". | Panel certificate cannot be deleted (`:L464`). |
| Files `AR/pages/files-page.tsx` | `Textarea` editor without Ctrl+S or syntax mode (`:L303-323`); `window.confirm` (`:L74, L91`); no breadcrumb, sorting, selection or keyboard support; plain-text empty state in the recovery dialog (`:L275-301`); revision conflicts shown as raw errors. | SHA-256 revision check on save (`:L139-154`); discard confirmation (`:L73-76`); name validation (`:L156-160`); recovery and history with restore. |
| Terminal `AR/pages/terminal-page.tsx` | Refit only on window resize (`:L59-61`); hard-coded theme; no note about pipe limits. | `useEffectEvent` keeps the session when the language changes (`:L19-23`); reconnect button; status badge. |
| Schedules `AR/pages/schedules-page.tsx` | Raw cron input with no preview or validation (`:L263`); native checkbox (`:L285`); `window.confirm` (`:L89`); output inside `<details>`; Run reports only a task number (`:L95`). | Polling pauses while hidden (`:L79-85`); busy flag prevents double actions; next-run column. |
| Backups `AR/pages/backups-page.tsx` | Load errors unhandled (`:L32-39`); digest shown as a loose code line (`:L54, L72`); no delete or download (backend). | SHA-256 verification per archive. |
| Firewall `AR/pages/firewall-page.tsx` | No empty state for rules; only raw reports. | Honest read-only view with per-tool reports and a truncation marker (`:L48-62`). |
| Monitor `AR/pages/monitor-page.tsx` | Never refreshes (`:L51-71`); no history charts; no process actions although the API exists (`AR-BE/router.rs:L28`); no inline validation for thresholds. | Read-only mode for non-admins (`:L176-185`). |
| Services & Host `AR/pages/system-page.tsx` | Label promises services; content is disks and NICs; errors swallowed; no refresh. | Clear tables. |
| Nodes `AR/pages/nodes-page.tsx` | No validation, no error toast, no delete confirmation (`:L53-62, L102-105`); placeholder-only fields (`:L118-145`). | Simple and readable. |
| Databases `AR/pages/databases-page.tsx` | Engine switch keeps port 5432 and user `postgres` (`:L44-50, L161-166`); unconfirmed delete; placeholder-only fields; no connection test. | Load and save errors toasted. |
| Containers `AR/pages/containers-page.tsx` | Rows keyed by index (`:L59`); errors swallowed; no refresh or filter. | Docker availability badge. |
| Tasks `AR/pages/tasks-page.tsx` | Raw status; output only after completion (backend); no filter or search; 100 rows maximum (backend). | Polling pauses while hidden; the open detail updates in place (`:L38-43`). |
| Logs `AR/pages/logs-page.tsx` | 120 rows, no filter/search/pagination; raw resource and action; IP column can be spoofed (4.4). | Clear columns. |
| MCP `AR/pages/mcp-page.tsx` | Toggle/create/delete without error handling or confirmation (`:L74-91, L163-166`); copy fails on HTTP; key lifetime fixed at 90 days and tools fixed to the read scope with no choice in the UI (`:L79-90`). | Endpoint shown with copy; key shown once. |
| Settings `AR/pages/settings-page.tsx` | Access save without confirmation or new-URL guidance (`:L168-182`); unconfirmed cert regeneration (`:L184-192`); members: no validation or error handling on create, unconfirmed delete, no role edit; tokens: no expiry, no "shown once" warning; invented access values for non-admins (`:L141-154`). | Role-aware tabs with fallback (`:L163-166`); MFA setup → enable → disable flow (`:L75-100, L225-295`); password change signs the user out (`:L194-211`). |
| Version dialog `AR/components/layout/version-dialog.tsx` | Always shows "Up to date", ignoring `has_update` (`:L15-22, L58`); the footer always shows an update arrow (`AR/components/layout/app-layout.tsx:L112`). | Fetches on first open only. |
| Login `AR/pages/login-page.tsx` | MFA code as a plain input; no return to the originally requested page. | Clear second MFA step (`:L40-67`); version footer. |
| Shell `AR/components/layout/*` | No task indicator; header refresh remounts the page and loses tab state (`AR/components/layout/app-layout.tsx:L86-90`). | Collapsible sidebar with tooltips, mobile drawer, Ctrl+K palette (`AR/components/command-palette.tsx`), delayed progress bar. |

### 4.3 API and data-contract gaps (backend)

| Need | Used by | Armilore today | Proposal |
| ---- | ------- | -------------- | -------- |
| Paginated list envelope with query params | 1Panel `ResPage { items, total }`, `ReqPage { page, pageSize }` (`1P/api/interface/index.ts:L13-30`); AcePanel `usePagedTable` (`AP/components/system/composables/usePagedTable.ts:L14-24`) | Full arrays with silent caps: tasks 100 (`AR-BE/handlers/apps.rs:L113`), operation logs 120 (`AR-BE/handlers/ops.rs:L400`), alerts 50 (`AR-BE/handlers/monitor.rs:L140`), MCP logs 50 (`AR-BE/handlers/ops.rs:L678`) | `?page=&page_size=&q=&status=&sort=` returning `{ items, total }` on tasks, logs and alerts first |
| Incremental task log | 1Panel `/logs/tasks/read` by line pages (`1P/api/modules/log.ts`); AcePanel WebSocket follow by byte offset (`AP/api/ws/index.ts`) | Output written once at the end (`AR-BE/handlers/apps.rs:L259`, `AR-BE/jobs.rs:L191`); `GET /tasks/{id}` returns status only (`AR-BE/handlers/apps.rs:L131-154`) | Append output while running (file per task or DB chunks) and `GET /tasks/{id}/log?offset=` → `{ text, next_offset, done, status }` |
| Task progress and cancel | 1Panel task progress fields (`1P/api/interface/log.ts`); AcePanel `POST /task/{id}/cancel` (`AP/api/panel/task/index.ts`) | none | Optional `progress`/`step`; `POST /tasks/{id}/cancel` that kills the `run.sh` process group |
| Running-task summary | 1Panel `GET /logs/tasks/executing/count`; AcePanel `GET /task/status` | `GET /tasks` (admin, 100 rows with full output) | `GET /tasks?status=running` or `GET /tasks/summary` for the header |
| Error codes and field errors | AcePanel 422 + translated messages (`AP/utils/http/index.ts:L37-55`); 1Panel messages localized through `Accept-Language` (`1P/api/index.ts:L39`) | `{ ok:false, error:"english text" }` (`AR-BE/handlers/mod.rs:L63-84`) | `{ ok:false, error:{ code, message, params?, fields? } }` and honour `Accept-Language` |
| Delete options | 1Panel website/app delete flags; AcePanel `delete(id, path, db)` (`AP/api/panel/website/index.ts`) | `DELETE /websites/{id}` with no options | add `?remove_root=` once site roots are managed |
| Website edit | 1Panel per-section endpoints; AcePanel `PUT /website/{id}` | Already supported by `POST /websites` with `id` (`AR-BE/handlers/websites.rs:L121-135, L199-232`) | none; build the UI (optional `PUT /websites/{id}` alias) |
| Preview of unsaved config | 1Panel compose diff; AcePanel diff editor | `GET /websites/{id}/preview` renders the saved spec only | `POST /websites/preview` that renders a spec without saving, for a diff before apply |
| Web server status | 1Panel `AppStatus` (`1P/components/app-status/index.vue`); AcePanel `is_installed` guard | Checked inside apply only | `GET /websites/runtime` → `{ installed, running, version, config_test }` |
| Cron next runs for a draft | 1Panel `loadNextHandle` (`1P/views/cronjob/cronjob/operate/index.vue:L1472`) | next run only for saved jobs | `POST /schedules/preview { expression }` → next five times, or compute in the browser |
| Cron run history | 1Panel records (`1P/views/cronjob/cronjob/record/index.vue`) | `last_status` / `last_output` only | `GET /schedules/{id}/runs` (task rows exist; filter by schedule) |
| Health notices | AcePanel health issues (`AP/components/system/HealthBanner.vue`) | none | `GET /health/notices` (plain HTTP, default entrance, Nginx missing, DB write failures) |
| Update info | 1Panel `loadUpgradeInfo`; both show release notes | `/version` returns `has_update`, `latest`, `release_notes` (`AR/components/layout/version-dialog.tsx:L15-22`) | none; render it |

### 4.4 Security note found while reading (backend, outside the UX scope)

`client_ip` trusts `X-Forwarded-For` and `X-Real-IP` from any client (`AR-BE/handlers/mod.rs:L99-118`),
and login rate limiting keys on that value (`AR-BE/handlers/auth.rs:L54-64`). A client can send a new
`X-Forwarded-For` value with each attempt to avoid the 10-per-minute limit, and the audit log records
whatever IP the client claims. AcePanel only accepts the IP header from configured trusted proxies
(`AP/views/setting/SettingSafe.vue:L136-175`). Suggest: use the socket peer address by default and accept
forwarding headers only from a configured trusted-proxy list.

---

## 5. Recommendations

Effort estimates: S ≤ 1 day, M 2-4 days, L 1-2 weeks, for one developer. "FE" = frontend only.

### P0: correctness or usability of shipped pages, and shared building blocks

| # | Recommendation | Value | Effort | Read first |
| - | -------------- | ----- | ------ | ---------- |
| P0-1 | API error and session layer: `ApiRequestError.name`/`code`, shared `errorMessage()` replacing `String(err)`, global 401 → login with a return path, localized network/timeout errors, `Accept-Language`. | Correct messages everywhere; no stuck pages after the session ends | S, FE | `AR/lib/api.ts:L42-85`; `1P/api/index.ts:L30-170`; `1P/utils/auth-response.ts`; `AP/utils/http/index.ts`; `AP/utils/http/helpers.ts`; `AP/router/guard/auth-guard.ts:L41-57` |
| P0-2 | `ConfirmDialog` + `useConfirm` (AlertDialog with affected names, option checkboxes, type-to-confirm, countdown, async pending, stays open on error). Replace every `window.confirm` and confirm the seven unconfirmed deletes. | Prevents data loss; one consistent flow | S-M, FE | `1P/components/confirm-dialog/index.vue`; `1P/components/del-dialog/index.vue`; `1P/views/website/website/delete/index.vue`; `AP/components/system/ConfirmDialog.vue`; `AP/components/system/composables/useConfirm.ts` |
| P0-3 | Async action pattern: `AsyncButton` (spinner, ignores double clicks) and per-row busy sets; every mutation wrapped with error toasts. | No double submits, no silent failures | S, FE | `AP/components/system/AppButton.vue`; AcePanel AGENTS.md front-end conventions; `AP/views/website/ListView.vue:L349-400` |
| P0-4 | Task center and non-blocking app actions: close the dialog after queueing, track the task globally, header indicator with a running count, Sheet with list and output, toast with "View log". | Users can leave long installs; failures become visible | M, FE (live output in P1-1) | `AR/pages/apps-page.tsx:L167-205`; `AR/lib/app-catalog.ts:L79-112`; `1P/views/app-store/detail/install/index.vue:L104-120`; `1P/components/task-list/index.vue`; `AP/layouts/header/components/TaskStatus.vue`; `AP/components/common/TaskWindow.vue` |
| P0-5 | `DataTable` on TanStack Table: search, facet filters, sorting, column visibility, selection with a bulk bar, pagination, skeleton/empty/error states. Roll out to Websites, Tasks, Logs, Files, Schedules. | One building block for every list page | M, FE | `1P/components/table/complex/ComplexTable.vue`; `1P/components/table/TableOperations.vue`; `AP/components/system/composables/usePagedTable.ts`; `AP/components/system/composables/useBulkDelete.ts`; https://ui.shadcn.com/docs/components/data-table |
| P0-6 | `StatusBadge` and a `status.*` message namespace, used by tasks, schedules, logs, containers, firewall and apps. | Translated, consistent states; spinners for running work | S, FE | `1P/components/status/index.vue:L82-142`; `AP/components/common/TaskWindow.vue:L22-31` |
| P0-7 | `copyText` with an insecure-context fallback and a `CopyButton`; success toast only after a real copy. | Copy works on `http://ip:port`, including one-time tokens | S, FE | `1P/utils/clipboard.ts`; `AP/views/ssh/IndexView.vue:L56`; `AR/pages/settings-page.tsx:L640-644` |
| P0-8 | Website edit and safer delete: an edit sheet or `/websites/:id` page (domain, type, root/upstream, enabled, remark) on the existing `POST /websites` with `id`; type-the-domain delete; remark column; Nginx status notice. | Closes the biggest gap on a shipped page without backend work | M, FE | `AR-BE/handlers/websites.rs:L83-135, L199-232`; `AP/views/website/EditModal.vue`; `1P/views/website/website/config/basic/index.vue`; `1P/views/website/website/delete/index.vue` |
| P0-9 | Settings access save: confirm restart-requiring changes, show and offer the new URL, validate listen and entrance, confirm certificate regeneration, pending states. | Admins do not lock themselves out | S, FE | `AR/pages/settings-page.tsx:L168-192`; `1P/views/setting/safe/port/index.vue:L40-70`; `1P/views/setting/safe/entrance/index.vue:L50-60`; `AP/views/setting/IndexView.vue:L76-100` |
| P0-10 | URL state and deep links: tabs as routes or `?tab=`; honour `?app=<id>` (dashboard) and `?install=<id>` (capability cards); capability cards hide "Install" for installed packages and confirm before installing. | Links and reloads land in the right place | S, FE | `AR/pages/dashboard-page.tsx:L635`; `AR/components/capability-apps-card.tsx:L55-128`; `1P/views/app-store/apps/index.vue` (`onMounted` install query); `1P/components/router-button/index.vue` |
| P0-11 | Version dialog honours `has_update`/`latest`; the footer shows the update icon only when an update exists. | Correctness | S, FE | `AR/components/layout/version-dialog.tsx:L15-61`; `AR/components/layout/app-layout.tsx:L101-114`; `1P/components/system-upgrade/index.vue` |

### P1

| # | Recommendation | Value | Effort | Read first |
| - | -------------- | ----- | ------ | ---------- |
| P1-1 | Live task output: the backend appends output while running and serves `GET /tasks/{id}/log?offset=`; a `LogViewer` (follow, search, wrap, copy, download, ANSI) in the task center, Tasks page and Cron. | See why an install fails while it runs | M BE + M FE | `AR-BE/handlers/apps.rs:L131-154, L259`; `AR-BE/jobs.rs:L191`; `1P/components/log/file/index.vue`; `AP/components/common/RealtimeLog.vue` |
| P1-2 | `CodeEditor` (CodeMirror 6, lazy): file editor with Ctrl+S, dirty marker, language by extension, a clear revision-conflict message; read-only nginx preview; diff before apply. | Safer config editing | M, FE | `1P/components/codemirror-pro/index.vue`; `AP/components/common/CommonEditor.vue`; `AP/components/file-editor/EditorToolbar.vue`; `AR/pages/files-page.tsx:L139-154, L303-323` |
| P1-3 | Paginated, filterable list endpoints and server mode in `DataTable` (tasks, operation logs, alerts). | History beyond the latest 100-120 rows | M, BE+FE | `1P/api/interface/index.ts:L13-30`; `AP/components/system/composables/usePagedTable.ts`; `AR-BE/handlers/apps.rs:L113`; `AR-BE/handlers/ops.rs:L400`; `AR-BE/handlers/monitor.rs:L140` |
| P1-4 | Error codes, `Accept-Language` and field errors in the backend; the frontend maps codes to keys and shows field errors inline. | Fully localized UI | M, BE+FE | `AR-BE/handlers/mod.rs:L15-84`; `AP/utils/http/helpers.ts`; AcePanel AGENTS.md backend conventions |
| P1-5 | Forms: `Field` + React Hook Form (+ Zod where useful), shared validators (domain, port, URL, cron, entrance, listen), engine-driven DB defaults, labels instead of placeholders. | Typos caught before the round-trip; accessibility | M, FE | https://ui.shadcn.com/docs/forms/react-hook-form; `1P/global/form-rules.ts`; `AP/views/app/TemplateDeployModal.vue:L70-100`; `AR/pages/databases-page.tsx:L44-50, L161-166` |
| P1-6 | Cron: preset builder with sentence preview and next runs, `Switch` in rows, Run opens the task log, run-history tab. | Fewer wrong schedules; visible results | M, FE (+S BE for history) | `AP/components/common/CronSelector.vue`; `AP/components/common/CronPreview.vue`; `1P/views/cronjob/cronjob/helper.ts`; `1P/views/cronjob/cronjob/record/index.vue` |
| P1-7 | App Store: detail sheet, Updates tab with count, uninstall dialog (options + type the name), upgrade confirmation naming the version, sort draft with Save/Cancel, "ignore this version" via `preference.ignored_update`. | Completes the install/upgrade/uninstall loop the README targets | M, FE | `1P/views/app-store/detail/index.vue`; `1P/views/app-store/installed/delete/index.vue`; `1P/views/app-store/installed/upgrade/index.vue`; `AP/views/app/InstalledView.vue`; `AR/lib/app-catalog.ts:L39-44` |
| P1-8 | Monitor: history charts with range presets and per-chart filters, refresh-rate selector, process table with a confirmed "End process", threshold validation; fold `/system` in as a tab. | One place for host health; uses an existing API | M, FE | `AP/views/monitor/SystemView.vue`; `AP/views/monitor/TimeRangePicker.vue`; `1P/views/host/monitor/monitor/index.vue`; `AR-BE/router.rs:L28` |
| P1-9 | Files: path bar (breadcrumb ↔ input), sorting, folders first, selection with batch delete, `ContextMenu`, keyboard shortcuts, recovery-area wording in the delete dialog. | Faster everyday file work with today's API | M, FE | `1P/views/host/file-management/index.vue:L10-640`; `1P/views/host/file-management/delete/index.vue`; `AP/views/file/ToolBar.vue` |
| P1-10 | Logs: filters, search, pagination, localized action names, details popover, clean with type-to-confirm or a date. | A usable audit trail | M, BE+FE | `1P/views/log/operation/index.vue`; `AP/views/log/LogTable.vue`; `AP/views/log/CleanPopover.vue`; `AP/views/log/OperationLog.vue` |
| P1-11 | Settings restructure: Account tab for every user (password; MFA with copyable secret and `InputOTP`), tokens with expiry and a "shown once" warning, member role edit/disable, About tab. | Clear ownership of each setting | M, FE (+S BE for token expiry) | `1P/views/setting/index.vue:L15-75`; `1P/layout/components/Sidebar/components/user-info/index.vue:L60-205`; `AP/views/setting/TokenModal.vue:L20-24, L125-140` |
| P1-12 | Notices: dashboard/global alerts for plain HTTP, default entrance and missing or stopped Nginx (with an install link), plus backend health. | Misconfiguration shows up early | S FE (+S BE) | `AP/views/home/IndexView.vue:L455-485`; `AP/components/system/HealthBanner.vue`; `1P/views/home/index.vue:L13-33`; `1P/components/app-status/index.vue` |
| P1-13 | Trusted-proxy handling for client IPs (backend security). | Login rate limiting works; audit IPs can be trusted | S-M, BE | 4.4; `AR-BE/handlers/mod.rs:L99-118`; `AR-BE/handlers/auth.rs:L54-64`; `AP/views/setting/SettingSafe.vue:L136-175` |

### P2

| # | Recommendation | Effort | Read first |
| - | -------------- | ------ | ---------- |
| P2-1 | Terminal: ResizeObserver fit now; with a PTY backend, the resize protocol, tabs, font zoom, WebGL/clipboard/web-links addons. | S now, M later | `AP/components/common/composables/useXterm.ts`; `1P/views/terminal/terminal/index.vue` |
| P2-2 | Certificates page: own route, colored expiry countdown, "used by", detail with PEM, fingerprint and download; ACME later. | M | `1P/views/website/ssl/index.vue`; `AP/views/cert/CertView.vue` |
| P2-3 | Backups: status badges, digest copy, grouping by source; restore/delete/download when the backend has them; per-resource backups sheet. | M | `1P/components/backup/index.vue`; `AP/views/backup/ListView.vue` |
| P2-4 | Firewall: status card, empty state, rule CRUD with a "keep these rules?" countdown and automatic rollback (backend). | L | `1P/views/host/firewall/rule/index.vue`; `AP/views/firewall/RuleView.vue` |
| P2-5 | Containers and databases: state chips, refresh, actions and logs when the backend allows; DB profile connection test and status. | M-L | `1P/views/container/container/index.vue`; `AP/views/container/ContainerView.vue`; `AP/views/database/ServerList.vue` |
| P2-6 | Table extras: persisted page size, refresh-rate selector, card view on mobile. | S-M | `1P/components/table/Table.ts`; `1P/components/table/TableSetting.vue`; `1P/components/table/complex/useCardColumns.ts` |
| P2-7 | Theme "System" option; chart, terminal and editor colors from CSS variables. | S | `1P/views/setting/panel/index.vue:L9-40`; `AR/providers/theme-provider.tsx` |
| P2-8 | i18n: `Intl` dates and relative times; lazy locale bundles once dictionaries grow. | S | `1P/lang/index.ts`; `AR/lib/format.ts` |
| P2-9 | Admin setting to hide unused modules; move from `adminOnly` booleans to permission keys when operator and viewer diverge. | S-M | `AP/main.ts:L20-33`; `1P/views/setting/panel/hidemenu/index.vue`; `1P/components/router-button/index.vue:L76-87` |

Not recommended now: a multi-page tab bar with keep-alive (both references have one:
`1P/layout/components/Tabs`, `AP/layouts/tab/IndexView.vue`). It adds state complexity Armilore does not
need yet. AI/agents, VM and toolbox modules are outside Armilore's scope (Armilore README roadmap).

---

## 6. Build order for shared components

1. `lib/api.ts` changes, `lib/errors.ts` (`errorMessage`), the 401 hook in `AuthProvider` (P0-1).
2. `ui/alert-dialog`, `components/confirm-dialog.tsx`, `hooks/use-confirm.ts` (P0-2).
3. `components/async-button.tsx` or `hooks/use-async-action.ts` (P0-3).
4. `components/status-badge.tsx` and the `status.*` namespace (P0-6).
5. `lib/clipboard.ts` and `components/copy-button.tsx` (P0-7).
6. `ui/checkbox`, `ui/skeleton`, `ui/empty`, `ui/spinner`, `ui/select`, `ui/pagination`, `ui/popover`,
   then `components/data-table/*` (P0-5).
7. `ui/sheet`, then the task center context/provider/hook with the header indicator (P0-4), then
   `components/log-viewer.tsx` (P1-1).
8. `ui/field`, `ui/input-group`, form helpers and `lib/validators.ts` (P1-5).
9. `components/code-editor.tsx` (CodeMirror 6, lazy) (P1-2).
10. `components/cron-input.tsx`, `components/path-bar.tsx`, `components/refresh-rate-select.tsx`,
    `components/health-notices.tsx` as their pages come up.

New providers follow web README's split (context in `contexts/`, provider in `providers/`, hook in
`hooks/`), and every new string goes through `t()` in all three locales.
