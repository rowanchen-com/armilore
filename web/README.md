# Armilore Web

React single-page app for the Armilore panel. `pnpm build` writes `dist/`, which the Rust binary
embeds at compile time ([`src/http/spa.rs`](../src/http/spa.rs)).

## Stack

React 19, TypeScript (strict), Vite, React Router, Tailwind CSS v4, shadcn/ui (new-york style on
Radix UI), Phosphor icons, Sonner toasts, ECharts and xterm.js. Use the pnpm version pinned in
[package.json](package.json). The [lockfile](pnpm-lock.yaml) lists resolved dependency versions.

## Scripts

| Command             | What it does                                                                                      |
| ------------------- | ------------------------------------------------------------------------------------------------- |
| `pnpm dev`          | Local UI at `127.0.0.1:5173/` or `127.0.0.1:5173/armilore`                                         |
| `pnpm build`        | Type-check (`tsc -b`) and build `dist/`                                                           |
| `pnpm lint`         | oxlint                                                                                            |
| `pnpm format`       | oxfmt formats the files in `src/`                                                                 |
| `pnpm format:check` | oxfmt in check mode                                                                               |

Vite proxies both `/api` and `/armilore/api` to `http://127.0.0.1:18080/armilore/api` for a
development panel with the `armilore` entrance. On a deployed panel, opening the entrance
sets a browser cookie and redirects to the root or the requested page.

## Layout

- `src/main.tsx` mounts the app. `src/app.tsx` composes the providers and lazy-loaded routes.
- `src/pages/<name>-page.tsx` exports `<Name>Page` and coordinates the route.
- `src/components/<feature>/` holds feature dialogs, tables, workspaces and their hooks.
  Local and remote views use the same container and terminal workspaces.
- `src/components/layout/` contains the app shell. Shared panel controls live in
  `src/components/common/` and generic UI primitives in `src/components/ui/`.
- `src/hooks/` contains shared hooks and their context objects. Keep React provider components
  in `src/providers/` for Fast Refresh.
- `src/lib/` contains the API client and shared logic. App contracts, form fields, instances
  and tuning live in `src/lib/apps/`. Shared task helpers live in `src/lib/tasks.ts`.
- `src/config/` holds navigation, `src/locales/<locale>/` holds messages by namespace,
  and `src/styles/globals.css` defines Tailwind styles and design tokens.

## Conventions

- Use kebab-case for files and folders, PascalCase for components and named exports for pages.
- Use relative imports within a folder and `@/` across folders. Import `cn` from
  `@/lib/utils` so it recognizes the custom theme tokens.
- Keep single-use helpers with their consumers. Share feature logic through its module.
  Importing a page from another page pulls route-specific dependencies into both views.

### Styling

Use the semantic tokens from `styles/globals.css`. Do not write `var(--…)` arbitrary values or hex
colors in class names. The only hex colors in TypeScript are chart series and the terminal theme.

| Purpose                     | Utilities                                                                                                                                                |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Page / surfaces             | `bg-background`, `bg-card`, `bg-popover`, `bg-muted` (subtle fill), `bg-accent` (hover)                                                                  |
| Text                        | `text-foreground`, `text-subtle-foreground` (secondary), `text-muted-foreground` (hints)                                                                 |
| Brand and status            | `primary`, `success`, `warning`, `destructive`; tints via opacity, e.g. `bg-success/12`                                                                  |
| Borders                     | `border` (default color), `border-border-strong`, `divide-border`                                                                                        |
| Density (per viewport tier) | `h-control`, `size-control`, `p-card`, `gap-grid`, `space-y-grid`, `p-page`, `h-topbar`, `w-sidebar`, `size-gauge`, `h-chart`, `max-w-login` |
| Type scale                  | `text-2xs` 11px, `text-xs` 12px, `text-sm` 13px, `text-base` 14px, `text-title` 16px, `text-kpi` 26px (desktop tier)                                     |
| Radius                      | `rounded-sm` 6px, `rounded-md` 8px (controls), `rounded-lg` 10px (cards)                                                                                 |
| Numbers and code            | `font-mono tabular-nums`                                                                                                                                 |

Size icons with `size-*`. Buttons, menu items and tabs give an icon without a `size-*` class a
default `size-4`.

### Components

Reach for `src/components/ui` before writing markup: `Card` (its `CardTitle` draws the brand
tick), `Table`, `Tabs` (also used as the segmented control), `NativeSelect`, `Label`, `Alert`
(`info`, `success`, `warning`, `destructive`), `Badge` (`default`, `secondary`, `success`,
`warning`, `destructive`, `outline`), `Button`, `Dialog`, `DropdownMenu`, `Command`, `Tooltip`,
`Switch`, `Input`, `Textarea`, `Kbd`.

App-level building blocks to reuse instead of re-implementing:

- `useConfirm()` (`hooks/use-confirm.ts`): `await confirm({ title, description, destructive, typeToConfirm })` before any destructive action. Never use `window.confirm`.
- `AsyncButton`: for mutations. It owns the pending spinner and can confirm before it runs.
- `StatusBadge`: shows a task, apply, certificate or enabled state with a translated label.
- `CopyButton`, `OneTimeSecret` and `copyText()` (`lib/clipboard.ts`): copying works over plain HTTP too.
- `errorMessage(err)` (`lib/api.ts`): the text to show in `toast.error(...)`. A 401 from a non-silent request signs the user out and returns them to the same page after login.

Components come from the shadcn/ui registry (`components.json`) and were then adapted to the
Armilore density and palette. When adding one with `pnpm dlx shadcn@latest add <name>`, do not pass
`--overwrite`: re-apply the local changes, and change the `cn` import to `@/lib/utils`.

### Internationalization

TypeScript checks that zh-TW, en, ja, ko, de, fr, ru and vi match the zh-CN source keys.
The language menu lives in General Settings. Saving a new language clears the query cache
and reloads the current page. Register each language in
`src/lib/i18n.ts`. The full dictionary loads on demand. The default setting follows the first
matching browser language, then the installer locale. Manual choices sync between tabs on the
same origin. Selecting the browser setting clears the saved override.

- Messages live in `src/locales/<locale>/<namespace>.ts`, and keys keep the namespace prefix
  (`'dash.memo'`, `'web.apply'`).
- Read them with `const { t } = useI18n()`. Placeholders use `{name}`:
  `t('apps.selected', { count })`.
- `t()` only accepts `MessageKey`, so type any key held in data as `MessageKey`.
- Every user-visible string goes through `t()`. Product names, paths, units and sample values
  (`127.0.0.1`, `0 3 * * *`) are exempt.
