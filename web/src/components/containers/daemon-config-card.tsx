import { useCallback, useState } from 'react';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/common/async-button';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { useI18n } from '@/hooks/use-i18n';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { api, errorMessage } from '@/lib/api';

interface DaemonCfg {
  registry_mirrors: string[];
  insecure_registries: string[];
  log_driver: string;
  log_max_size: string;
  log_max_file: string;
  data_root: string;
  live_restore: boolean;
  ipv6: boolean;
}

interface DaemonResp {
  revision: string;
  config: DaemonCfg;
}

interface Props {
  onSaved: () => void;
  onSavingChange: (saving: boolean) => void;
  pending: boolean;
  revision: number;
}

const drivers = ['json-file', 'local', 'journald', 'none'];
const endpoint = '/containers/daemon';

export function DaemonConfigCard({ pending, revision, onSaved, onSavingChange }: Props) {
  const { t } = useI18n();
  const [loaded, setLoaded] = useState<DaemonResp>();
  const [edit, setEdit] = useState<{ base: DaemonResp; draft: DaemonCfg; restart: boolean }>();
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const load = useCallback(async (read: PollFetcher, signal: AbortSignal) => {
    const latest = await read<DaemonResp>(endpoint, null);
    signal.throwIfAborted();
    setLoaded(latest);
  }, []);
  const { loading, loadError, refresh } = usePolling(load, {
    pollMs: 0,
    refreshKey: revision,
    paused: saving,
  });
  // Keep the original revision alongside the draft. A refresh must never silently
  // rebase unsaved edits onto another administrator's configuration.
  const base = edit?.base ?? loaded;
  const draft = edit?.draft ?? loaded?.config;
  const restart = edit?.restart ?? false;
  const conflict = base?.revision !== loaded?.revision;
  const canEdit = !!loaded?.revision && !pending && !saving && !loading && !loadError && !conflict;
  const rotating = draft && ['json-file', 'local'].includes(draft.log_driver);
  const originalDriver = base?.config.log_driver;
  const root = draft?.data_root.trim() ?? '';
  const changed = !!base && root !== base.config.data_root;
  const destination = root || '/var/lib/docker';
  const message = loadError || (conflict ? t('dk.daemonConflict') : error);

  function reset() {
    setEdit(undefined);
    setError('');
  }

  function change(patch: Partial<DaemonCfg>, nextRestart = restart) {
    if (!canEdit || !base || !draft) return;
    const next = { ...draft, ...patch };
    if (!nextRestart && JSON.stringify(next) === JSON.stringify(base.config)) {
      reset();
      return;
    }
    setError('');
    setEdit({ base, draft: next, restart: nextRestart });
  }

  async function save() {
    if (!canEdit || !edit) return;
    setSaving(true);
    onSavingChange(true);
    setError('');
    try {
      const config = { ...edit.draft, data_root: root };
      await api.put(
        endpoint,
        {
          config,
          revision: edit.base.revision,
          confirm_root: changed ? root : undefined,
          restart,
        },
        true,
      );
      // PUT returns only { saved: true }. Keep the new values visible until
      // the parent refreshes the engine and the server's canonical revision.
      setLoaded({ config, revision: '' });
      reset();
      toast.success(t('dk.daemonSaved'));
      onSaved();
    } catch (e) {
      if (e instanceof Error && /daemon\.json changed( during validation)?; reload/.test(e.message)) {
        setError(t('dk.daemonConflict'));
        refresh();
      } else setError(errorMessage(e));
    } finally {
      setSaving(false);
      onSavingChange(false);
    }
  }

  return (
    <Card className="@container min-w-0" aria-busy={loading || saving}>
      <CardHeader>
        <CardTitle>{t('dk.daemonConfig')}</CardTitle>
        <code className="text-xs break-all text-muted-foreground">/etc/docker/daemon.json</code>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        {!draft && !message && (
          <p role="status" className="text-muted-foreground">
            {t('common.loading')}
          </p>
        )}
        {draft && (
          <>
            <fieldset disabled={!canEdit} className="min-w-0 border-t pt-3">
              <legend className="float-left mb-3 w-full font-medium">{t('dk.registryGroup')}</legend>
              <div className="grid clear-both gap-4 @min-[36rem]:grid-cols-2">
                {(['registry_mirrors', 'insecure_registries'] as const).map((key) => (
                  <Label className="grid min-w-0 content-end gap-1.5" key={key}>
                    {t(key === 'registry_mirrors' ? 'dk.mirrors' : 'dk.insecureRegistries')}
                    <Textarea
                      rows={3}
                      className="min-h-20 font-mono"
                      spellCheck={false}
                      placeholder={
                        key === 'registry_mirrors' ? 'https://mirror.example.com' : '10.0.0.5:5000'
                      }
                      value={draft[key].join('\n')}
                      onChange={(e) =>
                        change({ [key]: e.target.value ? e.target.value.split('\n') : [] })
                      }
                    />
                  </Label>
                ))}
              </div>
            </fieldset>
            <fieldset disabled={!canEdit} className="min-w-0 border-t pt-3">
              <legend className="float-left mb-3 w-full font-medium">{t('dk.storageGroup')}</legend>
              <div className="grid clear-both items-end gap-4 @min-[36rem]:grid-cols-3">
                <Label className="grid min-w-0 gap-1.5">
                  {t('dk.logDriver')}
                  <NativeSelect
                    value={draft.log_driver}
                    onChange={(e) => change({ log_driver: e.target.value })}
                  >
                    {originalDriver && !drivers.includes(originalDriver) && (
                      <NativeSelectOption value={originalDriver}>{originalDriver}</NativeSelectOption>
                    )}
                    {drivers.map((name) => (
                      <NativeSelectOption key={name} value={name}>
                        {name}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                </Label>
                <Label className="grid min-w-0 gap-1.5">
                  {t('dk.logMaxSize')}
                  <Input
                    disabled={!rotating}
                    className="font-mono"
                    placeholder="100m"
                    value={rotating ? draft.log_max_size : ''}
                    onChange={(e) => change({ log_max_size: e.target.value })}
                  />
                </Label>
                <Label className="grid min-w-0 gap-1.5">
                  {t('dk.logMaxFile')}
                  <Input
                    disabled={!rotating}
                    type="number"
                    min={1}
                    className="font-mono"
                    placeholder="3"
                    value={rotating ? draft.log_max_file : ''}
                    onChange={(e) => change({ log_max_file: e.target.value })}
                  />
                </Label>
                <Label className="col-span-full grid min-w-0 gap-1.5">
                  {t('dk.dataRoot')}
                  <Input
                    className="font-mono"
                    spellCheck={false}
                    placeholder="/var/lib/docker"
                    value={draft.data_root}
                    onChange={(e) => change({ data_root: e.target.value })}
                  />
                </Label>
              </div>
            </fieldset>
            <fieldset disabled={!canEdit} className="min-w-0 border-t pt-3">
              <legend className="float-left mb-3 w-full font-medium">{t('dk.runtimeGroup')}</legend>
              <div className="grid clear-both gap-3 @min-[48rem]:grid-cols-3">
                <label className="flex items-center justify-between gap-3 rounded-md border px-3 py-2.5">
                  {t('dk.liveRestore')}
                  <Switch
                    disabled={!canEdit}
                    checked={draft.live_restore}
                    onCheckedChange={(live_restore) => change({ live_restore })}
                  />
                </label>
                <label className="flex items-center justify-between gap-3 rounded-md border px-3 py-2.5">
                  {t('dk.ipv6')}
                  <Switch
                    disabled={!canEdit}
                    checked={draft.ipv6}
                    onCheckedChange={(ipv6) => change({ ipv6 })}
                  />
                </label>
                <label className="flex items-center justify-between gap-3 rounded-md border px-3 py-2.5">
                  {t('dk.restartDocker')}
                  <Switch
                    disabled={!canEdit}
                    checked={restart}
                    onCheckedChange={(value) => change({}, value)}
                  />
                </label>
              </div>
            </fieldset>
          </>
        )}
        {message && (
          <div
            role="alert"
            className="flex items-center justify-between gap-3 rounded-md bg-destructive/10 p-3 text-destructive"
          >
            <p className="max-h-24 min-w-0 overflow-auto break-words">{message}</p>
            {loadError && (
              <Button variant="outline" size="sm" disabled={loading} onClick={refresh}>
                {t('containers.retry')}
              </Button>
            )}
          </div>
        )}
        {draft && (
          <div className="flex flex-wrap justify-end gap-2 border-t pt-4">
            <Button variant="outline" disabled={!edit || saving || loading} onClick={reset}>
              {t('dk.resetChanges')}
            </Button>
            <AsyncButton
              disabled={!canEdit || !edit}
              onClick={save}
              confirm={
                changed || restart
                  ? {
                      title: changed ? t('dk.dataRoot') : t('dk.restartDocker'),
                      description: [
                        changed ? t('containers.rootChange', { path: destination }) : '',
                        restart ? t('containers.restartWarning') : '',
                      ]
                        .filter(Boolean)
                        .join(' '),
                      typeToConfirm: changed ? destination : undefined,
                      destructive: true,
                      confirmText: t('common.save'),
                    }
                  : undefined
              }
            >
              {t('apps.workbench.saveConfig')}
            </AsyncButton>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
