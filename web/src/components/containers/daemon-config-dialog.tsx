import { useEffect, useState } from 'react';
import { Broom } from '@phosphor-icons/react';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/common/async-button';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { useConfirm } from '@/hooks/use-confirm';
import { taskAction } from '@/lib/tasks/actions';
import { useI18n } from '@/hooks/use-i18n';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { api, apiRequest, errorMessage } from '@/lib/api';
import { pruneActions, type PruneAction } from '@/lib/docker/resources';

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
  onClose: () => void;
  onPrune: (action: PruneAction) => void;
  pending: boolean;
}

const drivers = ['json-file', 'local', 'journald', 'none'];
export function DaemonConfigDialog({ onClose, onPrune, pending, onSaved }: Props) {
  const { t } = useI18n();
  const confirm = useConfirm();
  const [loaded, setLoaded] = useState<DaemonResp>();
  const [draft, setDraft] = useState<DaemonCfg>();
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [restart, setRestart] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void apiRequest<DaemonResp>('/containers/daemon', { signal, silent: true })
      .then((res) => {
        if (signal.aborted) return;
        setLoaded(res);
        setDraft(res.config);
      })
      .catch((e: unknown) => {
        if (!signal.aborted) setError(errorMessage(e));
      });
    return () => controller.abort();
  }, []);
  const canEdit = !!loaded && !pending && !saving;
  const rotating = draft && ['json-file', 'local'].includes(draft.log_driver);
  const originalDriver = loaded?.config.log_driver;
  function change(patch: Partial<DaemonCfg>) {
    setDraft((prev) => prev && { ...prev, ...patch });
  }
  async function save() {
    if (!canEdit || !draft || !loaded) return;
    const root = draft.data_root.trim();
    const changed = root !== loaded.config.data_root;
    const destination = root || '/var/lib/docker';
    if (
      (changed || restart) &&
      !(await confirm({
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
      }))
    )
      return;
    setSaving(true);
    setError('');
    try {
      await api.put(
        '/containers/daemon',
        {
          config: { ...draft, data_root: root },
          revision: loaded.revision,
          confirm_root: changed ? root : undefined,
          restart,
        },
        true,
      );
      toast.success(t('dk.daemonSaved'));
      onSaved();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(show) => {
        if (!show && !saving) onClose();
      }}
    >
      <DialogContent
        className="flex max-w-2xl flex-col p-0"
        scrollable={false}
        showCloseButton={!saving}
      >
        <DialogHeader className="m-0 border-b px-5 py-4">
          <DialogTitle>{t('dk.daemonConfig')}</DialogTitle>
        </DialogHeader>
        <div className="min-h-0 space-y-4 overflow-y-auto px-5 py-4">
          {!draft && !error && (
            <p role="status" className="text-sm text-muted-foreground">
              {t('common.loading')}
            </p>
          )}
          {draft && (
            <fieldset className="grid min-w-0 gap-4 text-sm" disabled={!canEdit}>
              <div className="grid gap-3 sm:grid-cols-2">
                <Label className="grid gap-1.5">
                  {t('dk.mirrors')}
                  <Textarea
                    rows={3}
                    className="font-mono"
                    placeholder="https://mirror.example.com"
                    value={draft.registry_mirrors.join('\n')}
                    onChange={(e) => change({ registry_mirrors: e.target.value.split('\n') })}
                  />
                </Label>
                <Label className="grid gap-1.5">
                  {t('dk.insecureRegistries')}
                  <Textarea
                    rows={3}
                    className="font-mono"
                    placeholder="10.0.0.5:5000"
                    value={draft.insecure_registries.join('\n')}
                    onChange={(e) => change({ insecure_registries: e.target.value.split('\n') })}
                  />
                </Label>
              </div>
              <div className="grid gap-3 sm:grid-cols-3">
                <label className="grid gap-1.5">
                  {t('dk.logDriver')}
                  <NativeSelect
                    value={draft.log_driver}
                    onChange={(e) => change({ log_driver: e.target.value })}
                  >
                    {originalDriver && !drivers.includes(originalDriver) && (
                      <NativeSelectOption value={originalDriver}>
                        {originalDriver}
                      </NativeSelectOption>
                    )}
                    {drivers.map((name) => (
                      <NativeSelectOption key={name} value={name}>
                        {name}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                </label>
                {rotating && (
                  <>
                    <Label className="grid gap-1.5">
                      {t('dk.logMaxSize')}
                      <Input
                        className="font-mono"
                        placeholder="100m"
                        value={draft.log_max_size}
                        onChange={(e) => change({ log_max_size: e.target.value })}
                      />
                    </Label>
                    <Label className="grid gap-1.5">
                      {t('dk.logMaxFile')}
                      <Input
                        type="number"
                        min={1}
                        className="font-mono"
                        placeholder="3"
                        value={draft.log_max_file}
                        onChange={(e) => change({ log_max_file: e.target.value })}
                      />
                    </Label>
                  </>
                )}
              </div>
              <Label className="grid gap-1.5">
                {t('dk.dataRoot')}
                <Input
                  className="font-mono"
                  placeholder="/var/lib/docker"
                  value={draft.data_root}
                  onChange={(e) => change({ data_root: e.target.value })}
                />
              </Label>
              <div className="grid gap-2 sm:grid-cols-2">
                <label className="flex items-center justify-between gap-2 rounded-md border px-3 py-2">
                  {t('dk.liveRestore')}
                  <Switch
                    disabled={!canEdit}
                    checked={draft.live_restore}
                    onCheckedChange={(live_restore) => change({ live_restore })}
                  />
                </label>
                <label className="flex items-center justify-between gap-2 rounded-md border px-3 py-2">
                  {t('dk.ipv6')}
                  <Switch
                    disabled={!canEdit}
                    checked={draft.ipv6}
                    onCheckedChange={(ipv6) => change({ ipv6 })}
                  />
                </label>
              </div>
              <label className="flex items-center justify-between gap-2 rounded-md border px-3 py-2">
                {t('dk.restartDocker')}
                <Switch disabled={!canEdit} checked={restart} onCheckedChange={setRestart} />
              </label>
            </fieldset>
          )}
          {loaded && (
            <fieldset disabled={saving}>
              {' '}
              <div className="space-y-2 rounded-md border bg-muted/20 p-3">
                <div className="flex items-center gap-1.5 text-xs font-semibold">
                  <Broom className="size-3.5 text-primary" />
                  {t('dk.prune')}
                </div>
                <div className="flex flex-wrap gap-2">
                  {Object.values(pruneActions).map((action) => (
                    <Button
                      key={action}
                      disabled={pending}
                      size="sm"
                      variant="outline"
                      onClick={() => onPrune(action)}
                    >
                      {taskAction(action, t)}
                    </Button>
                  ))}
                </div>
              </div>
            </fieldset>
          )}
        </div>
        {error && (
          <p
            role="alert"
            className="mx-5 max-h-24 overflow-auto rounded-md bg-destructive/10 p-3 text-sm break-words text-destructive"
          >
            {error}
          </p>
        )}
        <DialogFooter className="m-0 border-t px-5 py-3">
          <Button variant="outline" disabled={saving} onClick={onClose}>
            {t('common.close')}
          </Button>
          <AsyncButton disabled={!canEdit} onClick={save}>
            {t('common.save')}
          </AsyncButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
