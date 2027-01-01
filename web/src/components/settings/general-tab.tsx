import { useState, useRef } from 'react';
import { Info, Trash } from '@phosphor-icons/react';
import { toast } from 'sonner';
import armiloreLogo from '@/assets/armilore.svg';
import { useAuth } from '@/hooks/use-auth';
import { api, errorMessage } from '@/lib/api';
import {
  clearAllPanelUiCache,
  defaultPanelCache,
  setPanelCacheSettings,
  usePanelCacheSettings,
  type PanelCacheSettings,
} from '@/lib/panel-cache';
import { AsyncButton } from '@/components/common/async-button';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogPresence,
  DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { ACCENTS, LAYOUTS, type LayoutMode } from '@/config/appearance';
import { useTheme } from '@/hooks/use-theme';
import { useI18n } from '@/hooks/use-i18n';

import { LanguageMenu } from '@/components/layout/language-menu';
import { cn } from '@/lib/utils';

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

function PanelIdentity() {
  const { branding, saveBranding } = useAuth();
  const { t } = useI18n();
  const [name, setName] = useState(branding.name);
  const [logo, setLogo] = useState(branding.logo);
  const [busy, setBusy] = useState(false);
  const upload = useRef<HTMLInputElement>(null);

  async function chooseLogo(file: File) {
    setBusy(true);
    const url = URL.createObjectURL(file);
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 192;
      const scale = 192 / Math.max(image.naturalWidth, image.naturalHeight);
      const width = image.naturalWidth * scale,
        height = image.naturalHeight * scale;
      canvas
        .getContext('2d')!
        .drawImage(image, (192 - width) / 2, (192 - height) / 2, width, height);
      setLogo(canvas.toDataURL('image/png'));
    } catch {
      toast.error(t('set.logoInvalid'));
    } finally {
      URL.revokeObjectURL(url);
      setBusy(false);
    }
  }

  return (
    <form
      className="space-y-3 border-b pb-6"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        try {
          await saveBranding({ name: name.trim(), logo });
          setName(name.trim());
          toast.success(t('set.brandSaved'));
        } catch (error) {
          toast.error(errorMessage(error));
        } finally {
          setBusy(false);
        }
      }}
    >
      <label htmlFor="panel-name" className="font-medium">
        {t('set.panelName')}
      </label>
      <div className="flex items-center gap-3">
        <img src={logo || armiloreLogo} alt="" className="size-10 shrink-0 object-contain" />
        <Input
          id="panel-name"
          required
          maxLength={40}
          disabled={busy}
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="min-w-0 max-w-md"
        />
        <Button
          type="submit"
          disabled={
            busy || !name.trim() || (name.trim() === branding.name && logo === branding.logo)
          }
        >
          {t('common.save')}
        </Button>
      </div>
      <div className="flex flex-wrap gap-2 pl-[52px]">
        <input
          type="file"
          ref={upload}
          hidden
          accept="image/png,image/jpeg,image/webp,image/svg+xml,image/x-icon"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) void chooseLogo(file);
          }}
        />
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => upload.current?.click()}
        >
          {t('set.changeLogo')}
        </Button>
        {logo && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => setLogo('')}
          >
            {t('set.logoDefault')}
          </Button>
        )}
      </div>
    </form>
  );
}

const cacheCategories = ['tabs', 'pagination', 'refresh', 'search'] as const;
const cacheDurations = ['24h', 'week', 'month', 'forever'] as const;

function PanelCacheDrawer({
  settings,
  onClose,
}: {
  settings: PanelCacheSettings;
  onClose: () => void;
}) {
  const { isAdmin } = useAuth();
  const { t } = useI18n();
  const [changes, setChanges] = useState<Partial<PanelCacheSettings>>({});
  const [saving, setSaving] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const draft = { ...settings, ...changes };
  const disabled = !isAdmin || saving;

  async function save() {
    if (disabled) return;
    setSaving(true);
    try {
      setPanelCacheSettings(await api.put<PanelCacheSettings>('/panel/cache', draft));
      toast.success(t('common.changesSaved'));
      onClose();
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogContent
        drawer
        className="max-w-xl"
        showCloseButton={!saving}
        aria-describedby={undefined}
      >
        <DialogHeader>
          <DialogTitle>{t('set.cache.title')}</DialogTitle>
        </DialogHeader>
        <DialogBody>
          <Card className="px-4 pt-2 pb-5 shadow-none sm:px-5">
            {cacheCategories.map((category) => (
              <div key={category} className="flex items-center justify-between gap-4 py-3">
                <Label htmlFor={`panel-cache-${category}`}>{t(`set.cache.${category}`)}</Label>
                <Switch
                  id={`panel-cache-${category}`}
                  checked={draft[category]}
                  disabled={disabled}
                  onCheckedChange={(checked) => setChanges({ ...changes, [category]: checked })}
                />
              </div>
            ))}
            <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1">
                <Label htmlFor="panel-cache-duration">{t('set.cache.duration')}</Label>
                <Tooltip open={helpOpen} onOpenChange={setHelpOpen}>
                  <TooltipTrigger
                    type="button"
                    aria-label={t('set.cache.helper')}
                    className="cursor-help rounded p-1 text-muted-foreground hover:text-foreground"
                    onClick={(event) => {
                      event.preventDefault();
                      setHelpOpen(true);
                    }}
                  >
                    <Info className="size-4" weight="fill" />
                  </TooltipTrigger>
                  <TooltipContent className="max-w-[min(22rem,calc(100vw-2rem))] leading-relaxed">
                    {t('set.cache.helper')}
                  </TooltipContent>
                </Tooltip>
              </div>
              <NativeSelect
                id="panel-cache-duration"
                wrapperClassName="w-40"
                value={draft.duration}
                disabled={disabled}
                onChange={(event) =>
                  setChanges({
                    ...changes,
                    duration: event.target.value as PanelCacheSettings['duration'],
                  })
                }
              >
                {cacheDurations.map((duration) => (
                  <NativeSelectOption key={duration} value={duration}>
                    {t(`set.cache.${duration}`)}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </div>
          </Card>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="mt-3 h-auto max-w-full py-1.5 whitespace-normal"
            disabled={saving}
            onClick={() => {
              clearAllPanelUiCache();
              toast.success(t('set.cache.cleared'));
            }}
          >
            <Trash />
            {t('set.cache.clear')}
          </Button>
        </DialogBody>
        <DialogFooter>
          {isAdmin && (
            <Button
              type="button"
              variant="outline"
              disabled={saving}
              onClick={() => setChanges(defaultPanelCache)}
            >
              {t('set.cache.defaults')}
            </Button>
          )}
          <Button type="button" variant="outline" disabled={saving} onClick={onClose}>
            {t(isAdmin ? 'common.cancel' : 'common.close')}
          </Button>
          {isAdmin && <AsyncButton onClick={save}>{t('common.confirm')}</AsyncButton>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function PanelCacheRow() {
  const { t } = useI18n();
  const settings = usePanelCacheSettings();
  const [open, setOpen] = useState(false);
  const count = cacheCategories.filter((category) => settings[category]).length;

  return (
    <div className="flex flex-wrap items-center justify-between gap-4 border-t pt-5">
      <div className="space-y-1">
        <div className="font-medium">{t('set.cache.title')}</div>
        <p className="text-xs text-subtle-foreground">
          {count
            ? t('set.cache.summary', {
                count,
                total: cacheCategories.length,
                duration: t(`set.cache.${settings.duration}`),
              })
            : t('common.disabled')}
        </p>
      </div>
      <Button type="button" variant="outline" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        {t('set.cache.configure')}
      </Button>
      <DialogPresence>
        {open && <PanelCacheDrawer settings={settings} onClose={() => setOpen(false)} />}
      </DialogPresence>
    </div>
  );
}

export function GeneralSettingsTab() {
  const { isAdmin, branding } = useAuth();
  const { t } = useI18n();
  const { dark, setDark, accent, setAccent, layout, setLayout } = useTheme();

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('set.general')}</CardTitle>
      </CardHeader>
      <CardContent className="max-w-[780px] space-y-6">
        {isAdmin && <PanelIdentity key={branding.name + branding.logo.length} />}
        <div className="space-y-3">
          <div className="font-medium">{t('set.layout')}</div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {LAYOUTS.map(({ id, labelKey }) => {
              const active = layout === id;
              return (
                <button
                  key={id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setLayout(id)}
                  className={cn(
                    'flex cursor-pointer flex-col gap-2.5 rounded-[12px] border p-3 text-left transition-colors',
                    active
                      ? 'border-foreground bg-muted/50 ring-2 ring-foreground/15'
                      : 'border-border bg-card hover:border-border-strong hover:bg-muted/30',
                  )}
                >
                  <LayoutPreviewThumb mode={id} />
                  <div className="flex items-center justify-between text-sm font-semibold text-foreground">
                    <span>{t(labelKey)}</span>
                    {active && (
                      <span className="size-2 rounded-full bg-primary" aria-hidden="true" />
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-4 border-t pt-5">
          <div className="font-medium">{t('set.theme')}</div>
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

        <div className="flex flex-wrap items-center justify-between gap-4 border-t pt-5">
          <div>
            <div className="font-medium">{t('set.accent')}</div>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            {ACCENTS.map(({ id, labelKey }) => (
              <button
                key={id}
                type="button"
                onClick={() => setAccent(id)}
                title={t(labelKey)}
                aria-label={t(labelKey)}
                aria-pressed={accent === id}
                className={cn(
                  'size-6 cursor-pointer rounded-full border border-border/60 transition-opacity',
                  accent === id
                    ? 'ring-2 ring-foreground ring-offset-2 ring-offset-card'
                    : 'hover:ring-2 hover:ring-border',
                )}
                style={{ backgroundColor: `var(--swatch-${id})` }}
              />
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-4 border-t pt-5">
          <div className="font-medium">{t('set.language')}</div>
          <LanguageMenu bordered />
        </div>

        <PanelCacheRow />
      </CardContent>
    </Card>
  );
}
