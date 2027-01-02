import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { TextDiff } from '@/components/common/text-diff';
import { NativeInput } from '@/components/ui/native-input';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useConfirm } from '@/hooks/use-confirm';
import { useAuth } from '@/hooks/use-auth';
import { useI18n } from '@/hooks/use-i18n';
import { Source } from './compose-source';
import { ComposeHistory } from './compose-history';
import { projectDocument, projectOperation, type ProjectDocument } from './compose-document';
import { api, errorMessage } from '@/lib/api';
import { ServerPathField } from '@/components/common/server-path-field';
import type { AgentTarget } from '@/lib/agent-target';
import type { Editor } from '@/lib/docker/forms';
import { taskAction } from '@/lib/tasks/actions';
import type { DockerTask, useDockerTask } from './use-docker-task';
import { CancelTask } from '@/components/tasks/task-actions';
import { Spinner } from '@/components/ui/spinner';
import { formatBytes } from '@/lib/format';
import { useComposeTemplates, type ComposeTemplate } from './use-compose-templates';

function TemplatePicker({
  current,
  disabled,
  onSelect,
}: {
  current?: number;
  disabled: boolean;
  onSelect: (template: ComposeTemplate) => void;
}) {
  const { t } = useI18n();
  const { templates, loading, loadError, refresh } = useComposeTemplates();
  if (loadError)
    return (
      <div role="alert" className="flex items-center gap-2 text-sm text-destructive">
        <span className="wrap-anywhere">{loadError}</span>
        <Button type="button" variant="outline" size="sm" onClick={refresh} disabled={loading}>
          {t('containers.retry')}
        </Button>
      </div>
    );
  return (
    <label className="grid min-w-0 gap-1.5">
      {t('dk.tpl.picker')}
      <NativeSelect
        disabled={disabled || loading || !templates?.length}
        value={current ?? ''}
        onChange={(event) => {
          const item = templates?.find((template) => template.id === Number(event.target.value));
          if (item) onSelect(item);
        }}
      >
        <NativeSelectOption value="" disabled>
          {t(
            loading ? 'common.loading' : templates?.length ? 'dk.tpl.choose' : 'dk.tpl.noTemplates',
          )}
        </NativeSelectOption>
        {templates?.map((item) => (
          <NativeSelectOption key={item.id} value={item.id}>
            {item.name}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </label>
  );
}

export default function ComposeEditor({
  node,
  editor,
  canApply,
  task,
  submit,
  busy,
  close,
}: {
  node?: AgentTarget;
  editor: Editor;
  canApply: boolean;
  task?: DockerTask;
  submit: ReturnType<typeof useDockerTask>['submit'];
  busy: boolean;
  close: () => void;
}) {
  const { t } = useI18n();
  const { isAdmin } = useAuth();
  const confirm = useConfirm();
  const { target } = editor;
  const [name, setName] = useState(target ?? editor.value ?? '');
  const [initial, setInitial] = useState<ProjectDocument | undefined>(() =>
    target ? undefined : { text: editor.yaml ?? '', revision: '', dotenv: '', env_revision: '' },
  );
  const [text, setText] = useState(editor.yaml ?? '');
  const [template, setTemplate] = useState({
    id: editor.templateId,
    content: editor.yaml ?? '',
    revision: 0,
  });
  const [dotenv, setDotenv] = useState('');
  const [source, setSource] = useState<ProjectDocument>();
  const [directory, setDirectory] = useState('');
  const [importError, setImportError] = useState('');
  const [history, setHistory] = useState(false);
  const [needsEnv, setNeedsEnv] = useState(false);
  const [pull, setPull] = useState(false);
  const [persisted, setPersisted] = useState(false);
  const [deploying, setDeploying] = useState(false);
  const [tab, setTab] = useState('yaml');
  const [diff, setDiff] = useState(false);
  const [stale, setStale] = useState(false);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [saving, setSaving] = useState(false);
  const [submitted, setSubmitted] = useState<number>();
  const active = task && task.id === submitted ? task : undefined;
  const hasEnv = !!dotenv || needsEnv;
  const envChanged =
    !!initial && (dotenv !== (initial.dotenv ?? '') || hasEnv !== !!initial.env_revision);
  const yamlChanged = !!initial && text !== initial.text;
  const dirty =
    envChanged || yamlChanged || (!persisted && name !== (target ?? editor.value ?? ''));
  const yamlBytes = useMemo(() => new Blob([text]).size, [text]);
  const envBytes = useMemo(() => new Blob([dotenv]).size, [dotenv]);
  const size = tab === 'env' ? envBytes : yamlBytes;
  const invalid = Math.max(yamlBytes, envBytes) > 256 * 1024;
  const valid =
    !!initial && !!text.trim() && !!name.trim() && !invalid && !busy && !saving && !history;
  const ready = valid && ((!target && !persisted) || dirty);
  async function importProject() {
    if (busy || saving || target || persisted || node || !isAdmin || !directory.trim()) return;
    if ((text || hasEnv) && !(await confirm({ title: t('fs.discard'), destructive: true }))) return;
    setSaving(true);
    setImportError('');
    try {
      const doc = await api.post<ProjectDocument>(
        '/containers/compose-import',
        { path: directory.trim() },
        true,
      );
      load(doc);
      setTemplate({ id: undefined, content: doc.text, revision: template.revision + 1 });
      if (!name)
        setName(
          (directory.split('/').filter(Boolean).at(-1) ?? '')
            .toLowerCase()
            .replace(/[^a-z0-9_-]/g, '-')
            .replace(/^[-_]+/, '')
            .slice(0, 100),
        );
    } catch (e) {
      setImportError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  }
  async function applyTemplate(item: ComposeTemplate) {
    if (busy || saving || target || persisted || node || !isAdmin) return;
    if (
      text !== template.content &&
      text !== item.content &&
      !(await confirm({
        title: t('dk.tpl.replace'),
        description: t('dk.tpl.replaceHint'),
        confirmText: t('dk.tpl.use'),
        destructive: true,
      }))
    )
      return;
    // Reset only the YAML editor, including when reapplying a previously edited template.
    setSource((prev) => prev && { ...prev, text: item.content });
    setTemplate({ id: item.id, content: item.content, revision: template.revision + 1 });
    setText(item.content);
    setTab('yaml');
    setDiff(false);
  }
  function load(doc: ProjectDocument) {
    setSource(doc);
    setText(doc.text);
    setDotenv(doc.dotenv ?? '');
    setNeedsEnv(!!doc.env_revision);
    setTab('yaml');
    setDiff(false);
    setHistory(false);
  }
  useEffect(() => {
    if (!target) return;
    const controller = new AbortController();
    const { signal } = controller;
    void projectDocument(target, node, signal)
      .then((res) => {
        if (signal.aborted) return;
        if (!!editor.archived !== !!res.archived) {
          setStale(true);
          return;
        }
        setInitial(res);
        load(res);
        if (res.archived) setHistory(true);
      })
      .catch((err: unknown) => {
        if (!signal.aborted) setError(errorMessage(err));
      });
    return () => controller.abort();
  }, [node, target, retry, editor.archived]);
  useEffect(() => {
    if (!dirty) return;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener('beforeunload', beforeUnload);
    return () => window.removeEventListener('beforeunload', beforeUnload);
  }, [dirty]);
  async function dismiss() {
    if (saving) return;
    if (
      !dirty ||
      (await confirm({
        title: t('fs.discard'),
        confirmText: t('fs.discardConfirm'),
        destructive: true,
      }))
    )
      close();
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    const apply = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'apply';
    if (!initial || !(apply ? canApply && valid : ready)) return;
    const project = name.trim();
    if (
      apply &&
      !(await confirm({
        title: [node?.name, t('containers.saveDeploy'), project].filter(Boolean).join(' · '),
        description: t('containers.deployHint') + ' ' + t('containers.trusted'),
        confirmText: t('containers.saveDeploy'),
      }))
    )
      return;
    setSubmitted(undefined);
    setSaving(true);
    setDeploying(apply);
    try {
      if (
        await submit(projectOperation(project, initial, text, dotenv, hasEnv, apply, pull), {
          onQueued: (job) => setSubmitted(job.id),
        })
      ) {
        close();
      } else if (apply && !initial.revision) {
        // A new project is kept for inspection when its first deployment fails.
        // Only adopt the revision if the server has exactly the draft we sent.
        const existing = await projectDocument(project, node).catch(() => undefined);
        if (
          existing?.revision &&
          existing.text === text &&
          (existing.dotenv ?? '') === dotenv &&
          !!existing.env_revision === hasEnv
        ) {
          setPersisted(true);
          setInitial(existing);
        }
      }
    } finally {
      setSaving(false);
      setDeploying(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(value) => {
        if (!value) void dismiss();
      }}
    >
      <DialogContent
        drawer
        allowOutsideInteraction={!saving && !busy}
        showCloseButton={!saving}
        scrollable={false}
        className="max-w-4xl"
        aria-describedby={undefined}
      >
        <DialogHeader>
          <DialogTitle className="truncate">
            {node && node.name + ' · '}
            {target || persisted
              ? (initial?.archived ? t('containers.archivedProjects') : t('common.edit')) +
                ' · ' +
                name
              : t('containers.newProject')}
          </DialogTitle>
        </DialogHeader>
        <form
          className="flex min-h-0 flex-1 flex-col text-sm"
          onSubmit={save}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
              e.preventDefault();
              if (!e.repeat) e.currentTarget.requestSubmit();
            }
          }}
        >
          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-5 py-4 sm:px-6">
            {!target && !persisted && (
              <div className={!node && isAdmin ? 'grid gap-3 sm:grid-cols-2' : undefined}>
                <label className="grid gap-1.5">
                  {t('containers.project')}
                  <Input
                    autoFocus
                    required
                    maxLength={100}
                    pattern={'[a-z0-9][a-z0-9_\\-]*'}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    disabled={saving}
                    placeholder="my-service"
                  />
                </label>
                {!node && isAdmin && (
                  <TemplatePicker
                    current={text === template.content ? template.id : undefined}
                    disabled={saving || busy}
                    onSelect={(item) => void applyTemplate(item)}
                  />
                )}
              </div>
            )}
            {!node && isAdmin && !target && !persisted && (
              <details className="rounded-lg border p-3">
                <summary className="cursor-pointer">{t('containers.importDir')}</summary>
                <fieldset disabled={busy || saving} className="mt-3 grid gap-2">
                  <ServerPathField
                    directory
                    optional
                    label={t('containers.importHint')}
                    value={directory}
                    onChange={setDirectory}
                  />
                  <Button
                    variant="outline"
                    type="button"
                    disabled={!directory}
                    className="w-fit"
                    onClick={() => void importProject()}
                  >
                    {t('dk.tpl.import')}
                  </Button>
                  {importError && (
                    <p role="alert" className="text-destructive">
                      {importError}
                    </p>
                  )}
                </fieldset>
              </details>
            )}
            {!initial ? (
              error || stale ? (
                <div role="alert" className="space-y-2">
                  <p className="break-all text-destructive">
                    {stale ? t('containers.projectChanged') : error}
                  </p>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setError('');
                      setStale(false);
                      setRetry((n) => n + 1);
                    }}
                  >
                    {t('containers.retry')}
                  </Button>
                </div>
              ) : (
                <p className="p-10 text-center text-muted-foreground">{t('common.loading')}</p>
              )
            ) : history && initial.history?.length ? (
              <ComposeHistory
                target={name}
                node={node}
                versions={initial.history}
                text={text}
                dotenv={dotenv}
                load={load}
                cancel={() => {
                  if (initial.archived && !text) close();
                  else setHistory(false);
                }}
              />
            ) : (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  <Tabs value={tab} onValueChange={setTab}>
                    <TabsList>
                      <TabsTrigger value="yaml">
                        compose.yaml{yamlBytes > 256 * 1024 ? ' ⚠' : yamlChanged ? ' •' : ''}
                      </TabsTrigger>
                      {initial.env_revision !== undefined && (
                        <TabsTrigger value="env">
                          .env{envBytes > 256 * 1024 ? ' ⚠' : envChanged ? ' •' : ''}
                        </TabsTrigger>
                      )}
                    </TabsList>
                  </Tabs>
                  <span
                    className={
                      invalid ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'
                    }
                  >
                    {formatBytes(size)} / 256 KiB
                  </span>
                  <div className="ml-auto flex items-center gap-2">
                    {!!initial.history?.length && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={saving}
                        onClick={() => {
                          setSource({ ...initial, text, dotenv });
                          setHistory(true);
                        }}
                      >
                        {t('fs.history')} · {initial.history.length}
                      </Button>
                    )}
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      aria-pressed={diff}
                      onClick={() => setDiff(!diff)}
                    >
                      {t(diff ? 'common.edit' : 'apps.showDiff')}
                    </Button>
                  </div>
                </div>
                <div hidden={diff || tab !== 'yaml'}>
                  <Source
                    key={template.revision}
                    content={source?.text ?? (template.revision ? template.content : initial.text)}
                    env={false}
                    update={setText}
                    disabled={saving}
                  />
                </div>
                {initial.env_revision !== undefined && (
                  <div hidden={diff || tab !== 'env'}>
                    <Source
                      key={source?.env_revision}
                      content={source?.dotenv ?? initial.dotenv ?? ''}
                      env
                      update={setDotenv}
                      disabled={saving}
                    />
                  </div>
                )}
                {tab === 'env' && !dotenv && initial.env_revision !== undefined && (
                  <label className="flex items-center gap-2 text-xs text-muted-foreground">
                    <NativeInput
                      type="checkbox"
                      checked={needsEnv}
                      disabled={saving}
                      onChange={(e) => setNeedsEnv(e.target.checked)}
                    />
                    {t('containers.keepEmptyEnv')}
                  </label>
                )}
                {diff && (
                  <TextDiff
                    original={tab === 'env' ? (initial.dotenv ?? '') : initial.text}
                    modified={tab === 'env' ? dotenv : text}
                  />
                )}
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {t(tab === 'env' ? 'containers.dotenvHint' : 'containers.yamlHint')}{' '}
                  {t('containers.trusted')}
                </p>
              </>
            )}
          </div>
          {active?.status === 'running' &&
            active.output &&
            !active.output.startsWith('compose.') && (
              <pre className="mx-5 max-h-36 overflow-auto rounded-lg bg-muted p-2 text-xs whitespace-pre-wrap">
                {active.output}
              </pre>
            )}
          {active && active.status === 'running' && (
            <div
              role="status"
              className="mt-2 flex items-center gap-2 rounded-md bg-muted px-3 py-2"
            >
              <Spinner className="size-4" />
              <span className="mr-auto truncate">
                #{active.id} ·{' '}
                {active.cancelling
                  ? t('tkx.stopping')
                  : active.output?.startsWith('compose.')
                    ? taskAction(active.output, t)
                    : t('common.running')}
              </span>
              {active.cancellable && !active.cancelling && <CancelTask id={active.id} />}
            </div>
          )}
          {active &&
            active.status !== 'running' &&
            active.status !== 'success' &&
            active.output && (
              <p
                role="alert"
                className="mt-2 max-h-24 overflow-auto rounded-md bg-destructive/10 p-2 text-sm break-words text-destructive"
              >
                {active.output}
              </p>
            )}
          {!history && (
            <DialogFooter className="flex-wrap">
              {canApply && initial && (
                <label className="mr-auto flex items-center gap-2 text-xs">
                  <NativeInput
                    type="checkbox"
                    checked={pull}
                    disabled={saving}
                    onChange={(e) => setPull(e.target.checked)}
                  />
                  {t('containers.alwaysPull')}
                </label>
              )}
              <Button
                type="button"
                variant="outline"
                onClick={() => void dismiss()}
                disabled={saving}
              >
                {t('common.cancel')}
              </Button>
              <Button
                type="submit"
                value="save"
                variant={canApply ? 'outline' : 'default'}
                disabled={!ready}
              >
                {t(saving && !deploying ? 'common.loading' : 'common.save')}
              </Button>
              {canApply && (
                <Button type="submit" value="apply" disabled={!valid}>
                  {t(deploying ? 'common.loading' : 'containers.saveDeploy')}
                </Button>
              )}
            </DialogFooter>
          )}
        </form>
      </DialogContent>
    </Dialog>
  );
}
