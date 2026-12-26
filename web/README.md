# Armilore Web

React single-page app for the Armilore panel. `pnpm build` writes `dist/`, which the Rust binary
embeds at compile time ([`src/http/spa.rs`](../src/http/spa.rs)).

## Stack

React 19, TypeScript (strict), Vite, React Router, Tailwind CSS v4, shadcn/ui (new-york style on
Radix UI), Phosphor icons, Sonner toasts, ECharts and xterm.js. Use the pnpm version pinned in
[package.json](package.json). The [lockfile](pnpm-lock.yaml) lists resolved dependency versions.

## Scripts

| Command             | What it does                                                                                     |
| ------------------- | ------------------------------------------------------------------------------------------------ |
| `pnpm dev`          | Vite dev server on `:5173`, proxying `/armilore/api` to the `--dev` backend on `127.0.0.1:18080` |
| `pnpm build`        | Type-check (`tsc -b`) and build `dist/`                                                          |
| `pnpm lint`         | oxlint                                                                                           |
| `pnpm format`       | oxfmt formats the files in `src/`                                                                |
| `pnpm format:check` | oxfmt in check mode                                                                              |

## Layout

```text
src/
├── main.tsx              # entry point
├── app.tsx               # providers and routes (pages are lazy-loaded)
├── assets/               # images imported by components
├── components/
│   ├── ui/               # shadcn/ui primitives, adapted to the Armilore tokens
│   ├── layout/           # app shell: layout, sidebar, header, version dialog
│   └── *.tsx             # shared app components (command palette, route guards, ...)
├── config/               # static configuration (navigation)
├── contexts/             # React context objects and their types
├── hooks/                # use-auth, use-i18n, use-theme, use-mobile, ...
├── lib/                  # api client, formatting, i18n runtime, echarts, utils
├── locales/<locale>/     # translations, one file per namespace
├── pages/                # one route per file: <name>-page.tsx exports <Name>Page
├── providers/            # context providers
└── styles/globals.css    # Tailwind entry and design tokens
```

## Conventions

- **Files and folders** use kebab-case (`app-sidebar.tsx`, `use-auth.ts`). Components are
  PascalCase named exports; no default exports except locale files.
- **Imports** use the `@/` alias for anything outside the current folder. Import `cn` from
  `@/lib/utils`, never from the `cn` package: the local instance knows the custom theme tokens.
- **Pages** live in `src/pages/<name>-page.tsx` and export `<Name>Page`. Page-specific
  sub-components stay in the page file until a second page needs them; shared pieces move to
  `src/components/`.
- **Context** is split three ways so Fast Refresh keeps working: the context object in
  `contexts/`, the provider component in `providers/`, the hook in `hooks/`.

### Styling

Use the semantic tokens from `styles/globals.css`. Do not write `var(--…)` arbitrary values or hex
colors in class names. The only hex colors in TypeScript are chart series and the terminal theme.

| Purpose                     | Utilities                                                                                                                                                |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Page / surfaces             | `bg-background`, `bg-card`, `bg-popover`, `bg-muted` (subtle fill), `bg-accent` (hover)                                                                  |
| Text                        | `text-foreground`, `text-subtle-foreground` (secondary), `text-muted-foreground` (hints)                                                                 |
| Brand and status            | `primary`, `success`, `warning`, `destructive`; tints via opacity, e.g. `bg-success/12`                                                                  |
| Borders                     | `border` (default color), `border-border-strong`, `divide-border`                                                                                        |
| Density (per viewport tier) | `h-control`, `size-control`, `p-card`, `gap-grid`, `space-y-grid`, `p-page`, `h-topbar`, `h-footer`, `w-sidebar`, `size-gauge`, `h-chart`, `max-w-login` |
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

TypeScript checks that zh-TW, en, ru and vi provide all message keys defined by zh-CN.

- Messages live in `src/locales/<locale>/<namespace>.ts`, and keys keep the namespace prefix
  (`'dash.memo'`, `'web.apply'`).
- Read them with `const { t } = useI18n()`. Placeholders use `{name}`:
  `t('apps.selected', { count })`.
- `t()` only accepts `MessageKey`, so type any key held in data as `MessageKey`.
- Every user-visible string goes through `t()`. Product names, paths, units and sample values
  (`127.0.0.1`, `0 3 * * *`) are exempt.
