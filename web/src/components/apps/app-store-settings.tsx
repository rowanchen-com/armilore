import { useId, useState } from 'react';
import {
  CloudArrowDown,
  ArrowsClockwise,
  FloppyDisk,
  FileArrowUp,
  Broom,
} from '@phosphor-icons/react';
import { toast } from 'sonner';

import { StoreSyncBadge } from './store-sync-badge';
import { StoreImportDialog } from './store-import-dialog';
import { DialogPresence } from '@/components/ui/dialog';
import { refreshStoreCache } from '@/lib/apps/store-sync';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Spinner } from '@/components/ui/spinner';
import { SettingSwitch } from '@/components/common/setting-switch';
import { useAuth } from '@/hooks/use-auth';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import type { StoreSettings } from '@/lib/apps/types';
import { formatTimestamp } from '@/lib/format';

export type StoreSyncSource = 'remote' | 'local' | { archive: File; digest: string };

interface AppStoreSettingsProps {
  active: boolean;
  settings: StoreSettings;
  onChange: (next: StoreSettings) => void;
  onSync: (mode: StoreSyncSource) => Promise<boolean>;
  syncing: boolean;
}

export function AppStoreSettings({
  active,
  settings,
  onChange,
  onSync,
  syncing,
}: AppStoreSettingsProps) {
  const { t } = useI18n();
  const { isAdmin } = useAuth();
  const idPrefix = useId();

  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [draftRepo, setDraftRepo] = useState<string | null>(null);
  const [draftBranch, setDraftBranch] = useState<string | null>(null);
  const [draftHours, setDraftHours] = useState<number | null>(null);
  const hours = draftHours ?? settings.auto_sync_interval_hours;
  const saving = savingKey !== null;
  const locked = !isAdmin || syncing || saving;
  async function clearCache() {
    if (locked) return;
    setSavingKey('cache');
    try {
      await refreshStoreCache();
      toast.success(t('apps.cacheCleared'));
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setSavingKey(null);
    }
  }
  function discard() {
    setDraftRepo(null);
    setDraftBranch(null);
    setDraftHours(null);
  }

  const repoUrl = draftRepo ?? settings.sync_repo_url;
  const branch = draftBranch ?? (settings.sync_branch || 'main');
  const repoDirty =
    repoUrl.trim() !== settings.sync_repo_url ||
    (branch.trim() || 'main') !== (settings.sync_branch || 'main') ||
    hours !== settings.auto_sync_interval_hours;

  async function save(key: string, changes: Partial<StoreSettings>) {
    if (locked) return false;
    setSavingKey(key);
    try {
      const saved = await api.put<StoreSettings>('/apps/settings', changes);
      onChange(saved);
      toast.success(t('apps.storeSettings.saved'));
      return true;
    } catch (err) {
      toast.error(errorMessage(err));
      return false;
    } finally {
      setSavingKey(null);
    }
  }

  async function saveRepoConfig() {
    const saved = await save('repo', {
      sync_repo_url: repoUrl.trim(),
      sync_branch: branch.trim() || 'main',
      auto_sync_interval_hours: hours,
    });
    if (saved) discard();
    return saved;
  }

  // Keep unsaved source edits when switching between store tabs.
  if (!active) return null;
  const defaults = [
    [
      'apps.storeSettings.install',
      [
        [
          'install_allow_port',
          'apps.storeSettings.installAllowPort',
          'apps.storeSettings.installAllowPortDesc',
        ],
      ],
    ],
    [
      'apps.storeSettings.upgrade',
      [
        [
          'upgrade_backup',
          'apps.storeSettings.upgradeBackup',
          'apps.storeSettings.upgradeBackupDesc',
        ],
        [
          'upgrade_delete_image',
          'apps.storeSettings.upgradeDeleteImage',
          'apps.storeSettings.upgradeDeleteImageDesc',
        ],
      ],
    ],
    [
      'apps.storeSettings.uninstall',
      [
        [
          'uninstall_delete_backup',
          'apps.storeSettings.uninstallDeleteBackup',
          'apps.storeSettings.uninstallDeleteBackupDesc',
        ],
        [
          'uninstall_delete_image',
          'apps.storeSettings.uninstallDeleteImage',
          'apps.storeSettings.uninstallDeleteImageDesc',
        ],
      ],
    ],
  ] as const;
  return (
    <div className="space-y-grid">
      <Card>
        <CardHeader className="items-start">
          <div className="min-w-0 space-y-1">
            <CardTitle>{t('apps.storeSettings.repoTitle')}</CardTitle>
            <p className="text-sm leading-relaxed text-muted-foreground wrap-anywhere">
              {t('apps.storeSettings.repoDescription')}
            </p>
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <StoreSyncBadge
              details={settings}
              status={syncing ? 'syncing' : settings.last_sync_status}
            />
            {settings.last_sync_commit && (
              <Badge variant="outline" className="font-mono">
                {settings.last_sync_commit}
              </Badge>
            )}
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid min-w-0 items-end gap-4 sm:grid-cols-2 xl:grid-cols-[minmax(0,2fr)_minmax(0,0.8fr)_minmax(0,1.2fr)]">
            <div className="min-w-0 space-y-1.5 sm:col-span-2 xl:col-span-1">
              <Label htmlFor={idPrefix + '-repo'}>{t('apps.storeSettings.repoUrl')}</Label>
              <Input
                id={idPrefix + '-repo'}
                value={repoUrl}
                disabled={locked}
                autoComplete="off"
                spellCheck={false}
                placeholder={t('apps.storeSettings.repoUrlPlaceholder')}
                onChange={(e) => setDraftRepo(e.target.value)}
              />
            </div>
            <div className="min-w-0 space-y-1.5">
              <Label htmlFor={idPrefix + '-branch'}>{t('apps.storeSettings.repoBranch')}</Label>
              <Input
                id={idPrefix + '-branch'}
                value={branch}
                disabled={locked}
                autoComplete="off"
                spellCheck={false}
                placeholder="main"
                onChange={(e) => setDraftBranch(e.target.value)}
              />
            </div>
            <div className="min-w-0 space-y-1.5">
              <Label htmlFor={idPrefix + '-hours'}>{t('apps.storeSettings.autoSyncLabel')}</Label>
              <NativeSelect
                id={idPrefix + '-hours'}
                value={String(hours)}
                disabled={locked}
                onChange={(e) => setDraftHours(Number(e.target.value))}
              >
                <NativeSelectOption value="0">
                  {t('apps.storeSettings.autoSyncManual')}
                </NativeSelectOption>
                {[3, 6, 12, 24].map((n) => (
                  <NativeSelectOption key={n} value={String(n)}>
                    {t(
                      n === 6
                        ? 'apps.storeSettings.autoSyncHoursRecommended'
                        : 'apps.storeSettings.autoSyncHours',
                      { hours: n },
                    )}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </div>
          </div>
          <dl className="flex flex-wrap gap-x-8 gap-y-2 text-sm">
            <div className="flex min-w-0 flex-wrap gap-x-2">
              <dt className="text-muted-foreground">{t('apps.storeSettings.catalogPath')}</dt>
              <dd className="font-mono wrap-anywhere">{settings.catalog_path || '—'}</dd>
            </div>
            <div className="flex flex-wrap gap-x-2">
              <dt className="text-muted-foreground">{t('apps.storeSettings.lastSync')}</dt>
              <dd className="tabular-nums">
                {settings.last_sync_at
                  ? formatTimestamp(settings.last_sync_at)
                  : t('apps.storeSettings.neverSynced')}
              </dd>
            </div>
            {settings.next_auto_sync_at > 0 && settings.auto_sync_interval_hours > 0 && (
              <div className="flex flex-wrap gap-x-2">
                <dt className="text-muted-foreground">{t('apps.storeSettings.nextAutoSync')}</dt>
                <dd className="tabular-nums">{formatTimestamp(settings.next_auto_sync_at)}</dd>
              </div>
            )}
          </dl>
          {!syncing && settings.last_sync_message && (
            <p role="status" className="text-sm text-muted-foreground wrap-anywhere">
              {settings.last_sync_message}
            </p>
          )}
          {isAdmin && (
            <div className="flex flex-wrap items-center gap-2 border-t pt-4">
              <Button variant="outline" disabled={locked} onClick={() => void clearCache()}>
                {savingKey === 'cache' ? <Spinner /> : <Broom />}
                {t('apps.clearStoreCache')}
              </Button>
              <Button variant="outline" disabled={locked} onClick={() => setImportOpen(true)}>
                <FileArrowUp />
                {t('apps.importStore')}
              </Button>
              {repoDirty ? (
                <>
                  <Button variant="outline" disabled={locked} onClick={discard}>
                    {t('common.cancel')}
                  </Button>
                  <Button variant="outline" disabled={locked} onClick={() => void saveRepoConfig()}>
                    {savingKey === 'repo' ? <Spinner /> : <FloppyDisk />}
                    {t('apps.storeSettings.saveRepo')}
                  </Button>
                </>
              ) : (
                settings.has_local_catalog && (
                  <Button variant="outline" disabled={locked} onClick={() => void onSync('local')}>
                    <ArrowsClockwise />
                    {t('apps.syncLocal')}
                  </Button>
                )
              )}
              <Button
                disabled={locked}
                onClick={async () => {
                  if (repoDirty && !(await saveRepoConfig())) return;
                  await onSync('remote');
                }}
              >
                {syncing ? <Spinner /> : <CloudArrowDown />}
                {t(repoDirty ? 'apps.storeSettings.saveAndSync' : 'apps.storeSettings.syncNow')}
              </Button>
            </div>
          )}
        </CardContent>
      </Card>
      <DialogPresence>
        {isAdmin && importOpen && (
          <StoreImportDialog
            onSync={onSync}
            autoSync={settings.auto_sync_interval_hours > 0}
            locked={locked}
            onClose={() => setImportOpen(false)}
          />
        )}
      </DialogPresence>
      <Card className="divide-y px-card">
        {defaults.map(([title, rows]) => (
          <section
            key={title}
            className="grid min-w-0 items-start gap-3 py-card lg:grid-cols-[minmax(10rem,20%)_minmax(0,1fr)] lg:gap-8"
          >
            <h3 className="text-sm font-semibold wrap-anywhere">{t(title)}</h3>
            <div className="min-w-0 divide-y">
              {rows.map(([key, label, description]) => (
                <SettingSwitch
                  key={key}
                  label={t(label)}
                  description={t(description)}
                  checked={settings[key]}
                  disabled={locked}
                  aria-busy={savingKey === key}
                  onCheckedChange={(value) => void save(key, { [key]: value })}
                />
              ))}
            </div>
          </section>
        ))}
      </Card>
    </div>
  );
}
