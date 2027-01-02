import { lazy, Suspense, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { AsyncButton } from '@/components/common/async-button';
import type { ConfigEditorHandle } from '@/components/common/config-editor';
import { ConfigEditorLoading } from '@/components/common/config-editor-loading';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useConfirm } from '@/hooks/use-confirm';
import { useI18n } from '@/hooks/use-i18n';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { api, errorMessage } from '@/lib/api';
import {
  daemonEndpoint,
  defaultSocket,
  inspectDaemonJson,
  rotatesLogs,
  type DaemonAction,
  type DaemonConfig,
  type DaemonState,
} from '@/lib/docker/daemon';
import { formatJson } from '@/lib/format-json';
import { DaemonBasicConfig } from './daemon-basic-config';
import { DaemonServiceBar } from './daemon-service-bar';

const ConfigEditor = lazy(() => import('@/components/common/config-editor'));

interface Props {
  onSaved: () => void;
  onLoadingChange: (loading: boolean) => void;
  onSavingChange: (saving: boolean) => void;
  pending: boolean;
  revision: number;
}

interface Edit {
  base: DaemonState;
  config: DaemonConfig;
  rotate: boolean;
  raw: string;
}

export function DaemonConfigCard({
  pending,
  revision,
  onLoadingChange,
  onSaved,
  onSavingChange,
}: Props) {
  const { t } = useI18n();
  const confirm = useConfirm();
  const editor = useRef<ConfigEditorHandle>(null);
  const id = useId();
  const [mode, setMode] = useState('basic');
  const [loaded, setLoaded] = useState<DaemonState>();
  const [edit, setEdit] = useState<Edit>();
  const [editorKey, setEditorKey] = useState(0);
  const [restartAfterSave, setRestartAfterSave] = useState(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const load = useCallback(async (read: PollFetcher, signal: AbortSignal) => {
    const latest = await read<DaemonState>(daemonEndpoint, null);
    signal.throwIfAborted();
    setLoaded(latest);
  }, []);
  const { loading, loadError, refresh } = usePolling(load, { pollMs: 0, refreshKey: revision });

  useEffect(() => {
    onLoadingChange(loading);
    return () => onLoadingChange(false);
  }, [loading, onLoadingChange]);

  // Keep the original revision alongside the draft. A refresh must never silently
  // rebase unsaved edits onto another administrator's configuration.
  const base = edit?.base ?? loaded;
  const draft = edit?.config ?? base?.config;
  const rotate = edit?.rotate ?? (!!draft && rotatesLogs(draft));
  const raw = edit?.raw ?? base?.raw ?? '';
  const full = mode === 'full';
  const inspected = useMemo(
    () => (full && base ? inspectDaemonJson(raw, base.raw) : undefined),
    [full, raw, base],
  );
  const conflict = base?.revision !== loaded?.revision;
  const busy = pending || saving || loading;
  const canEdit = !!loaded?.revision && !busy && !loadError && !conflict;
  const root = full ? inspected?.root : draft?.data_root.trim();
  const rootChanged = root !== undefined && root !== base?.config.data_root;
  const destination = root || '/var/lib/docker';
  const socket = draft?.socket.trim() || defaultSocket;
  const socketChanged = full ? !!inspected?.socketChanged : socket !== base?.config.socket;
  const restart = restartAfterSave || socketChanged;
  const invalid = full
    ? !inspected && t('daemon.invalidJson')
    : rotate && draft && !rotatesLogs(draft) && t('daemon.invalidRotation');
  const message = loadError || (conflict ? t('dk.daemonConflict') : error || invalid);

  function reset() {
    setEdit(undefined);
    setError('');
    setRestartAfterSave(false);
    setEditorKey((n) => n + 1);
  }

  async function switchMode(next: string) {
    if (busy || next === mode) return;
    if (
      edit &&
      !(await confirm({
        title: t('fs.discard'),
        description: t('daemon.switchHint'),
        confirmText: t('fs.discardConfirm'),
        destructive: true,
      }))
    )
      return;
    reset();
    setMode(next);
  }

  function change(patch: Partial<DaemonConfig>, nextRotate = rotate) {
    if (!canEdit || !base || !draft) return;
    const config = { ...draft, ...patch };
    setError('');
    setEdit(
      JSON.stringify(config) === JSON.stringify(base.config) &&
        nextRotate === rotatesLogs(base.config)
        ? undefined
        : { base, config, raw: base.raw, rotate: nextRotate },
    );
  }

  function changeRaw(value: string) {
    if (!canEdit || !base) return;
    setError('');
    setEdit(value === base.raw ? undefined : { base, config: base.config, rotate, raw: value });
  }

  function format() {
    const formatted = formatJson(raw, 1024 * 1024);
    if (formatted === null) setError(t('kv.formatError'));
    else if (formatted !== raw) editor.current?.replaceText(formatted);
  }

  function setWriting(writing: boolean) {
    setSaving(writing);
    onSavingChange(writing);
  }

  async function control(action: DaemonAction) {
    if (busy || !loaded || loadError) return;
    setWriting(true);
    try {
      await api.post(daemonEndpoint + '/action', { action, confirm: true }, true);
      toast.success(t('common.actionCompleted'));
    } finally {
      setWriting(false);
      onSaved();
    }
  }

  async function save() {
    if (!canEdit || !edit || invalid || root === undefined) return;
    setWriting(true);
    setError('');
    try {
      await api.put(
        daemonEndpoint,
        {
          ...(full ? { raw } : { config: { ...edit.config, data_root: root, socket } }),
          revision: edit.base.revision,
          confirm_root: rootChanged ? root : undefined,
          restart,
        },
        true,
      );
      // Replace the editor with the server's masked, canonical document after saving.
      setLoaded(undefined);
      reset();
      toast.success(t('dk.daemonSaved'));
      onSaved();
    } catch (e) {
      const stale =
        e instanceof Error && /daemon\.json changed( during validation)?; reload/.test(e.message);
      setError(stale ? t('dk.daemonConflict') : errorMessage(e));
      if (stale || restart) refresh();
    } finally {
      setWriting(false);
    }
  }

  return (
    <>
      {loaded && <DaemonServiceBar state={loaded} disabled={busy || !!loadError} run={control} />}
      <Card className="@container min-w-0 space-y-4 p-card text-sm" aria-busy={loading || saving}>
        {!draft && !message && (
          <p role="status" className="text-muted-foreground">
            {t('common.loading')}
          </p>
        )}
        {loaded && draft && base && (
          <Tabs value={mode} onValueChange={(next) => void switchMode(next)} className="gap-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <TabsList aria-label={t('dk.daemonConfig')}>
                <TabsTrigger value="basic" disabled={busy}>
                  {t('daemon.basic')}
                </TabsTrigger>
                <TabsTrigger value="full" disabled={busy}>
                  {t('daemon.full')}
                </TabsTrigger>
              </TabsList>
              <code id={id + '-label'} className="min-w-0 text-xs break-all text-muted-foreground">
                /etc/docker/daemon.json
              </code>
            </div>
            <TabsContent value="basic">
              <DaemonBasicConfig
                state={loaded}
                draft={draft}
                rotate={rotate}
                change={change}
                disabled={!canEdit}
              />
            </TabsContent>
            <TabsContent value="full" className="min-w-0 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="min-w-0 flex-[1_1_22rem] text-xs leading-relaxed text-muted-foreground">
                  {t('daemon.rawHint')}
                </p>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={!canEdit || !inspected}
                  onClick={format}
                >
                  {t('kv.format')}
                </Button>
              </div>
              <Suspense fallback={<ConfigEditorLoading />}>
                <ConfigEditor
                  ref={editor}
                  key={base.revision + '-' + editorKey}
                  id={id}
                  initial={raw}
                  syntax="json"
                  onChange={changeRaw}
                  readOnly={!canEdit}
                />
              </Suspense>
            </TabsContent>
          </Tabs>
        )}
        {message && (
          <div
            role="alert"
            className="flex items-center justify-between gap-3 rounded-md bg-destructive/10 p-3 text-destructive"
          >
            <p className="max-h-24 min-w-0 overflow-auto wrap-anywhere">{message}</p>
            {loadError && (
              <Button variant="outline" size="sm" disabled={loading} onClick={refresh}>
                {t('containers.retry')}
              </Button>
            )}
          </div>
        )}
        {draft && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
            <div className="min-w-0 space-y-1">
              <Label className="font-normal">
                <Switch
                  disabled={!canEdit || socketChanged}
                  checked={restart}
                  onCheckedChange={setRestartAfterSave}
                />
                {t('dk.restartDocker')}
              </Label>
              {socketChanged && (
                <p role="status" className="text-xs text-muted-foreground">
                  {t('daemon.socketRestart')}
                </p>
              )}
            </div>
            <div className="ml-auto flex flex-wrap justify-end gap-2">
              <Button
                variant="outline"
                disabled={busy || (!edit && !restartAfterSave)}
                onClick={reset}
              >
                {t('dk.resetChanges')}
              </Button>
              <AsyncButton
                disabled={!canEdit || !edit || !!invalid}
                onClick={save}
                confirm={
                  rootChanged || restart
                    ? {
                        title: rootChanged ? t('dk.dataRoot') : t('dk.restartDocker'),
                        description: [
                          rootChanged ? t('containers.rootChange', { path: destination }) : '',
                          restart ? t('containers.restartWarning') : '',
                        ]
                          .filter(Boolean)
                          .join(' '),
                        typeToConfirm: rootChanged ? destination : undefined,
                        destructive: true,
                        confirmText: t('common.save'),
                      }
                    : undefined
                }
              >
                {t('apps.workbench.saveConfig')}
              </AsyncButton>
            </div>
          </div>
        )}
      </Card>
    </>
  );
}
