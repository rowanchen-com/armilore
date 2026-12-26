import { useId, useState } from 'react';
import {
  ArrowCircleUp as ArrowUpCircle,
  CloudArrowDown as CloudDownload,
  ArrowsClockwise as FolderSync,
  GitBranch,
  PlugsConnected as PlugZap,
  FloppyDisk as Save,
  Trash as Trash2,
} from '@phosphor-icons/react';
import { toast } from 'sonner';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import { useAuth } from '@/hooks/use-auth';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import type { StoreSettings } from '@/lib/app-catalog';
import { formatTimestamp } from '@/lib/format';

interface AppStoreSettingsProps {
  settings: StoreSettings;
  onChange: (next: StoreSettings) => void;
  onSync: (mode: 'remote' | 'local', repoUrl?: string, branch?: string) => Promise<void>;
  syncing?: boolean;
}

/**
 * App Store Settings Panel:
 * - Catalog Repository & Smart Auto-Sync (configurable cadence + exponential backoff + 3-failure circuit breaker)
 * - Default toggles pre-applied in Install, Upgrade, and Uninstall modals
 */
export function AppStoreSettings({
  settings,
  onChange,
  onSync,
  syncing = false,
}: AppStoreSettingsProps) {
  const { t } = useI18n();
  const { isAdmin } = useAuth();
  const idPrefix = useId();

  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [draftRepo, setDraftRepo] = useState<string | null>(null);
  const [draftBranch, setDraftBranch] = useState<string | null>(null);

  const repoUrl = draftRepo ?? settings.sync_repo_url;
  const branch = draftBranch ?? (settings.sync_branch || 'main');
  const repoDirty =
    (draftRepo !== null && draftRepo.trim() !== settings.sync_repo_url) ||
    (draftBranch !== null && draftBranch.trim() !== (settings.sync_branch || 'main'));

  async function toggle<K extends keyof StoreSettings>(key: K, value: boolean) {
    if (!isAdmin || savingKey) return;
    const next = { ...settings, [key]: value };
    setSavingKey(key);
    try {
      const saved = await api.put<StoreSettings>('/apps/settings', next);
      onChange(saved);
      toast.success(t('common.save'));
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSavingKey(null);
    }
  }

  async function updateAutoSyncInterval(hours: number) {
    if (!isAdmin || savingKey) return;
    setSavingKey('auto_sync_interval_hours');
    try {
      const saved = await api.put<StoreSettings>('/apps/settings', {
        ...settings,
        auto_sync_interval_hours: hours,
      });
      onChange(saved);
      toast.success(t('common.save'));
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSavingKey(null);
    }
  }

  async function saveRepoConfig() {
    if (!isAdmin || savingKey) return;
    setSavingKey('repo');
    try {
      const saved = await api.put<StoreSettings>('/apps/settings', {
        ...settings,
        sync_repo_url: repoUrl.trim(),
        sync_branch: branch.trim() || 'main',
      });
      onChange(saved);
      setDraftRepo(null);
      setDraftBranch(null);
      toast.success(t('common.save'));
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSavingKey(null);
    }
  }

  const circuitPaused = settings.auto_sync_interval_hours > 0 && settings.consecutive_failures >= 3;

  const syncStatusBadge =
    settings.last_sync_status === 'syncing' || syncing ? (
      <Badge variant="secondary" className="gap-1 text-primary">
        <Spinner className="size-3" />
        {t('apps.storeSettings.statusSyncing')}
      </Badge>
    ) : settings.last_sync_status === 'success' ? (
      <Badge variant="success" dot>
        {t('apps.storeSettings.statusSuccess')}
      </Badge>
    ) : settings.last_sync_status === 'degraded' ? (
      <Badge variant="warning" dot>
        {circuitPaused
          ? t('apps.storeSettings.statusPaused')
          : t('apps.storeSettings.statusDegraded')}
      </Badge>
    ) : settings.last_sync_status === 'failed' ? (
      <Badge variant="destructive" dot>
        {t('apps.storeSettings.statusFailed')}
      </Badge>
    ) : (
      <Badge variant="secondary" dot>
        {t('apps.storeSettings.statusIdle')}
      </Badge>
    );

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-base font-semibold text-foreground">{t('apps.storeSettings.title')}</h2>
        <p className="mt-1 text-xs text-muted-foreground">{t('apps.storeSettings.desc')}</p>
      </div>

      {/* Catalog Repository & Smart Auto-Sync Card */}
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 pb-3">
          <div className="space-y-0.5">
            <CardTitle className="flex items-center gap-2 text-sm">
              <GitBranch className="size-4 text-primary" />
              {t('apps.storeSettings.repoTitle')}
            </CardTitle>
            <p className="text-xs text-muted-foreground">{t('apps.storeSettings.repoDesc')}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {syncStatusBadge}
            {settings.last_sync_commit && (
              <Badge variant="outline" className="font-mono">
                {settings.last_sync_commit}
              </Badge>
            )}
          </div>
        </CardHeader>
        <CardContent className="space-y-4 pt-0">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-6">
            <div className="space-y-1.5 md:col-span-3">
              <Label htmlFor={`${idPrefix}-repo`} className="text-xs font-medium text-foreground">
                {t('apps.storeSettings.repoUrl')}
              </Label>
              <Input
                id={`${idPrefix}-repo`}
                value={repoUrl}
                disabled={!isAdmin || savingKey === 'repo'}
                placeholder={t('apps.storeSettings.repoUrlPlaceholder')}
                className="font-mono text-xs"
                onChange={(e) => setDraftRepo(e.target.value)}
              />
            </div>
            <div className="space-y-1.5 md:col-span-1">
              <Label htmlFor={`${idPrefix}-branch`} className="text-xs font-medium text-foreground">
                {t('apps.storeSettings.repoBranch')}
              </Label>
              <Input
                id={`${idPrefix}-branch`}
                value={branch}
                disabled={!isAdmin || savingKey === 'repo'}
                placeholder="main"
                className="font-mono text-xs"
                onChange={(e) => setDraftBranch(e.target.value)}
              />
            </div>
            <div className="space-y-1.5 md:col-span-2">
              <Label
                htmlFor={`${idPrefix}-cadence`}
                className="text-xs font-medium text-foreground"
              >
                {t('apps.storeSettings.autoSyncLabel')}
              </Label>
              <NativeSelect
                id={`${idPrefix}-cadence`}
                value={String(settings.auto_sync_interval_hours ?? 6)}
                disabled={!isAdmin || savingKey !== null}
                onChange={(e) => void updateAutoSyncInterval(Number(e.target.value))}
              >
                <NativeSelectOption value="0">
                  {t('apps.storeSettings.autoSyncManual')}
                </NativeSelectOption>
                <NativeSelectOption value="3">
                  {t('apps.storeSettings.autoSyncHours', { hours: 3 })}
                </NativeSelectOption>
                <NativeSelectOption value="6">
                  {t('apps.storeSettings.autoSyncHoursRecommended', { hours: 6 })}
                </NativeSelectOption>
                <NativeSelectOption value="12">
                  {t('apps.storeSettings.autoSyncHours', { hours: 12 })}
                </NativeSelectOption>
                <NativeSelectOption value="24">
                  {t('apps.storeSettings.autoSyncHours', { hours: 24 })}
                </NativeSelectOption>
              </NativeSelect>
            </div>
          </div>

          <p className="text-xs text-muted-foreground">{t('apps.storeSettings.autoSyncHint')}</p>

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-[8px] border border-border bg-muted/35 px-3.5 py-2.5 text-xs">
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
                <span>{t('apps.storeSettings.catalogPath')}:</span>
                <span className="truncate font-mono text-foreground">
                  {settings.catalog_path || '—'}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
                <span>{t('apps.storeSettings.lastSync')}:</span>
                <span className="font-mono text-foreground tabular-nums">
                  {settings.last_sync_at
                    ? formatTimestamp(settings.last_sync_at)
                    : t('apps.storeSettings.neverSynced')}
                </span>
                {settings.next_auto_sync_at > 0 && settings.auto_sync_interval_hours > 0 && (
                  <>
                    <span>· {t('apps.storeSettings.nextAutoSync')}:</span>
                    <span className="font-mono text-foreground tabular-nums">
                      {formatTimestamp(settings.next_auto_sync_at)}
                    </span>
                  </>
                )}
                {settings.last_sync_message && (
                  <span className="text-subtle-foreground">· {settings.last_sync_message}</span>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {repoDirty && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={!isAdmin || savingKey !== null}
                  onClick={() => void saveRepoConfig()}
                >
                  {savingKey === 'repo' ? <Spinner /> : <Save className="size-3.5" />}
                  {t('apps.storeSettings.saveRepo')}
                </Button>
              )}
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!isAdmin || syncing}
                onClick={() => void onSync('local')}
              >
                <FolderSync weight="regular" className="size-3.5" />
                {t('apps.syncLocal')}
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={!isAdmin || syncing}
                onClick={async () => {
                  if (repoDirty) await saveRepoConfig();
                  await onSync('remote', repoUrl.trim(), branch.trim() || 'main');
                }}
              >
                {syncing ? <Spinner /> : <CloudDownload className="size-3.5" />}
                {t('apps.storeSettings.syncNow')}
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Install Defaults */}
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-sm">
              <PlugZap className="size-4 text-primary" />
              {t('apps.storeSettings.install')}
            </CardTitle>
          </CardHeader>
          <CardContent className="divide-y divide-border pt-0">
            <div className="flex items-center justify-between gap-4 py-3 first:pt-0 last:pb-0">
              <div className="space-y-0.5">
                <div className="text-sm font-medium text-foreground">
                  {t('apps.storeSettings.installAllowPort')}
                </div>
                <div className="text-xs text-muted-foreground">
                  {t('apps.storeSettings.installAllowPortDesc')}
                </div>
              </div>
              <Switch
                checked={settings.install_allow_port}
                disabled={!isAdmin || savingKey !== null}
                onCheckedChange={(v) => void toggle('install_allow_port', v)}
              />
            </div>
          </CardContent>
        </Card>

        {/* Upgrade Defaults */}
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-sm">
              <ArrowUpCircle className="size-4 text-primary" />
              {t('apps.storeSettings.upgrade')}
            </CardTitle>
          </CardHeader>
          <CardContent className="divide-y divide-border pt-0">
            <div className="flex items-center justify-between gap-4 py-3 first:pt-0">
              <div className="space-y-0.5">
                <div className="text-sm font-medium text-foreground">
                  {t('apps.storeSettings.upgradeBackup')}
                </div>
                <div className="text-xs text-muted-foreground">
                  {t('apps.storeSettings.upgradeBackupDesc')}
                </div>
              </div>
              <Switch
                checked={settings.upgrade_backup}
                disabled={!isAdmin || savingKey !== null}
                onCheckedChange={(v) => void toggle('upgrade_backup', v)}
              />
            </div>
            <div className="flex items-center justify-between gap-4 py-3 last:pb-0">
              <div className="space-y-0.5">
                <div className="text-sm font-medium text-foreground">
                  {t('apps.storeSettings.upgradeDeleteImage')}
                </div>
                <div className="text-xs text-muted-foreground">
                  {t('apps.storeSettings.upgradeDeleteImageDesc')}
                </div>
              </div>
              <Switch
                checked={settings.upgrade_delete_image}
                disabled={!isAdmin || savingKey !== null}
                onCheckedChange={(v) => void toggle('upgrade_delete_image', v)}
              />
            </div>
          </CardContent>
        </Card>

        {/* Uninstall Defaults */}
        <Card className="lg:col-span-2">
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-sm">
              <Trash2 className="size-4 text-destructive" />
              {t('apps.storeSettings.uninstall')}
            </CardTitle>
          </CardHeader>
          <CardContent className="grid grid-cols-1 gap-4 pt-0 lg:grid-cols-2">
            <div className="flex items-center justify-between gap-4 rounded-[8px] border border-border bg-muted/30 p-3.5">
              <div className="space-y-0.5">
                <div className="text-sm font-medium text-foreground">
                  {t('apps.storeSettings.uninstallDeleteBackup')}
                </div>
                <div className="text-xs text-muted-foreground">
                  {t('apps.storeSettings.uninstallDeleteBackupDesc')}
                </div>
              </div>
              <Switch
                checked={settings.uninstall_delete_backup}
                disabled={!isAdmin || savingKey !== null}
                onCheckedChange={(v) => void toggle('uninstall_delete_backup', v)}
              />
            </div>

            <div className="flex items-center justify-between gap-4 rounded-[8px] border border-border bg-muted/30 p-3.5">
              <div className="space-y-0.5">
                <div className="text-sm font-medium text-foreground">
                  {t('apps.storeSettings.uninstallDeleteImage')}
                </div>
                <div className="text-xs text-muted-foreground">
                  {t('apps.storeSettings.uninstallDeleteImageDesc')}
                </div>
              </div>
              <Switch
                checked={settings.uninstall_delete_image}
                disabled={!isAdmin || savingKey !== null}
                onCheckedChange={(v) => void toggle('uninstall_delete_image', v)}
              />
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
