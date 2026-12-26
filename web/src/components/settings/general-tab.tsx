import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ACCENTS, LAYOUTS, type Accent, type LayoutMode } from '@/contexts/theme-context';
import { useI18n } from '@/hooks/use-i18n';
import { useTheme } from '@/hooks/use-theme';
import { isLocale, LOCALE_OPTIONS, type MessageKey } from '@/lib/i18n';
import { cn } from '@/lib/utils';

const ACCENT_SWATCHES: Record<Accent, { color: string; darkColor?: string; labelKey: MessageKey }> =
  {
    ink: { color: '#14161b', darkColor: '#f3f4f6', labelKey: 'set.accentInk' },
    cobalt: { color: '#2563eb', labelKey: 'set.accentCobalt' },
    gold: { color: '#d4a853', labelKey: 'set.accentGold' },
    indigo: { color: '#4f46e5', labelKey: 'set.accentIndigo' },
    emerald: { color: '#059669', labelKey: 'set.accentEmerald' },
    rose: { color: '#e11d48', labelKey: 'set.accentRose' },
  };

const LAYOUT_META: Record<LayoutMode, { labelKey: MessageKey; descKey: MessageKey }> = {
  inset: { labelKey: 'set.layoutInset', descKey: 'set.layoutInsetDesc' },
  top: { labelKey: 'set.layoutTop', descKey: 'set.layoutTopDesc' },
};

function LayoutPreviewThumb({ mode }: { mode: LayoutMode }) {
  if (mode === 'top') {
    return (
      <div className="flex h-[58px] w-full flex-col overflow-hidden rounded-[7px] border border-border bg-background">
        <div className="flex h-3 items-center gap-1 border-b border-border px-1.5">
          <span className="size-1.5 rounded-full bg-foreground" />
          <span className="h-1 w-4 rounded-full bg-foreground/70" />
          <span className="h-1 w-4 rounded-full bg-muted-foreground/30" />
          <span className="h-1 w-4 rounded-full bg-muted-foreground/30" />
        </div>
        <div className="flex h-2.5 items-center gap-1.5 border-b border-border bg-shell/70 px-1.5">
          <span className="h-1 w-3.5 rounded-full bg-foreground/75" />
          <span className="h-1 w-3.5 rounded-full bg-muted-foreground/30" />
        </div>
        <div className="grid flex-1 grid-cols-3 gap-1 p-1.5">
          <div className="rounded-[3px] bg-muted" />
          <div className="rounded-[3px] bg-muted" />
          <div className="rounded-[3px] bg-muted" />
        </div>
      </div>
    );
  }
  return (
    <div className="flex h-[58px] w-full gap-1 overflow-hidden rounded-[7px] border border-border bg-shell p-1">
      <div className="flex w-5 shrink-0 flex-col gap-1 p-0.5">
        <span className="size-1.5 rounded-full bg-foreground" />
        <span className="mt-0.5 h-1.5 w-full rounded-[2px] bg-card shadow-xs" />
        <span className="h-1 w-3/4 rounded-full bg-muted-foreground/30" />
        <span className="h-1 w-3/4 rounded-full bg-muted-foreground/30" />
      </div>
      <div className="flex flex-1 flex-col overflow-hidden rounded-[5px] border border-border/80 bg-card shadow-2xs">
        <div className="h-2.5 border-b border-border/70" />
        <div className="grid flex-1 grid-cols-2 gap-1 p-1.5">
          <div className="rounded-[3px] bg-muted" />
          <div className="rounded-[3px] bg-muted" />
        </div>
      </div>
    </div>
  );
}

export function GeneralSettingsTab() {
  const { locale, setLocale, t } = useI18n();
  const { dark, setDark, accent, setAccent, layout, setLayout } = useTheme();

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('set.general')}</CardTitle>
      </CardHeader>
      <CardContent className="max-w-[780px] space-y-6">
        <div className="space-y-3">
          <div>
            <div className="font-medium">{t('set.layout')}</div>
            <div className="text-xs text-muted-foreground">{t('set.layoutDesc')}</div>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {LAYOUTS.map((id) => {
              const active = layout === id;
              const meta = LAYOUT_META[id];
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setLayout(id)}
                  className={cn(
                    'flex cursor-pointer flex-col gap-2.5 rounded-[12px] border p-3 text-left transition-colors',
                    active
                      ? 'border-foreground bg-muted/50 ring-2 ring-foreground/15'
                      : 'border-border bg-card hover:border-border-strong hover:bg-muted/30',
                  )}
                >
                  <LayoutPreviewThumb mode={id} />
                  <div className="space-y-0.5">
                    <div className="flex items-center justify-between text-sm font-semibold text-foreground">
                      <span>{t(meta.labelKey)}</span>
                      {active && (
                        <span className="size-2 rounded-full bg-primary" aria-hidden="true" />
                      )}
                    </div>
                    <div className="text-xs leading-snug text-muted-foreground">
                      {t(meta.descKey)}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex items-center justify-between gap-4 border-t pt-5">
          <div>
            <div className="font-medium">{t('set.theme')}</div>
            <div className="text-xs text-muted-foreground">{t('set.themeDesc')}</div>
          </div>
          <Tabs
            value={dark ? 'dark' : 'light'}
            onValueChange={(value) => setDark(value === 'dark')}
          >
            <TabsList>
              <TabsTrigger value="light">{t('set.light')}</TabsTrigger>
              <TabsTrigger value="dark">{t('set.dark')}</TabsTrigger>
            </TabsList>
          </Tabs>
        </div>

        <div className="flex items-center justify-between gap-4 border-t pt-5">
          <div>
            <div className="font-medium">{t('set.accent')}</div>
          </div>
          <div className="flex items-center gap-2.5">
            {ACCENTS.map((id) => {
              const sw = ACCENT_SWATCHES[id];
              const fill = dark && sw.darkColor ? sw.darkColor : sw.color;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setAccent(id)}
                  title={t(sw.labelKey)}
                  className={cn(
                    'size-6 cursor-pointer rounded-full border border-border/60 transition-opacity',
                    accent === id
                      ? 'ring-2 ring-foreground ring-offset-2 ring-offset-card'
                      : 'opacity-80 hover:opacity-100',
                  )}
                  style={{ backgroundColor: fill }}
                />
              );
            })}
          </div>
        </div>

        <div className="flex items-center justify-between gap-4 border-t pt-5">
          <div className="font-medium">{t('set.language')}</div>
          <Tabs
            value={locale}
            onValueChange={(value) => {
              if (isLocale(value)) setLocale(value);
            }}
          >
            <TabsList>
              {LOCALE_OPTIONS.map((opt) => (
                <TabsTrigger key={opt.value} value={opt.value}>
                  {opt.label}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        </div>
      </CardContent>
    </Card>
  );
}
