import { useRef, useState } from 'react';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/common/async-button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { useConfirm } from '@/hooks/use-confirm';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import { Repository, type ReleasePreview } from './repository';
import { daemonPath, type DaemonItem } from '@/lib/daemon-types';
import { serviceRuntimes, type ServiceRuntime } from '@/lib/service-runtimes';

interface Props {
  editing?: DaemonItem;
  base?: DaemonItem;
  items: DaemonItem[];
  projects: boolean;
  initialRuntime?: ServiceRuntime;
  onClose: () => void;
  onQueued: (task: number) => void;
  onSaved: () => Promise<void>;
}

function outside(value: string, max: number) {
  return value !== '' && (!Number.isInteger(+value) || +value < 1 || +value > max);
}

function candidateName(base: DaemonItem, items: DaemonItem[]) {
  const names = new Set(items.map(({ name }) => name));
  const stem = base.name.replace(/-r\d+$/, '');
  let version = 2;
  for (const name of names) {
    const match = name.match(/^(.*)-r(\d{1,6})$/);
    if (match && match[1] === stem.slice(0, 46 - match[2].length)) {
      version = Math.max(version, Number(match[2]) + 1);
    }
  }
  return stem.slice(0, 46 - String(version).length) + '-r' + version;
}

// Only relocate whole path arguments or option values. A URL containing the
// original path, another project's prefix or a literal dollar sign must stay intact.
function releaseCommand(base: DaemonItem, directory: string) {
  const from = base.working_dir.replace(/\/+$/, '');
  const to = directory.trim().replace(/\/+$/, '');
  if (!from || !to.startsWith('/') || /["'\\]/.test(to)) return base.exec_start;
  return base.exec_start.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s]+/g, (word) => {
    const quote = /^["']/.test(word) ? word[0] : '';
    const plain = quote ? word.slice(1, -1) : word;
    const option = plain.match(/^-+[\w.-]+=/)?.[0] ?? '';
    const path = plain.slice(option.length);
    if (path !== from && !path.startsWith(from + '/')) return word;
    const value = option + to + path.slice(from.length);
    const wrap = quote || (/\s/.test(value) ? '"' : '');
    return wrap + value + wrap;
  });
}

export function DaemonEditor({
  editing,
  base,
  items,
  projects,
  initialRuntime,
  onClose,
  onQueued,
  onSaved,
}: Props) {
  const { t } = useI18n();
  const submitButton = useRef<HTMLButtonElement>(null);
  const template = base ?? editing;
  const [runtime, setRuntime] = useState<string>(
    () => initialRuntime ?? serviceRuntimes.find(({ id }) => id === template?.runtime)?.id ?? '',
  );
  const runtimeExample = serviceRuntimes.find(({ id }) => id === runtime)?.example;
  const [name, setName] = useState(() =>
    base ? candidateName(base, items) : (editing?.name ?? ''),
  );
  const [description, setDescription] = useState(
    base?.description === 'Armilore Managed Service: ' + base?.name
      ? ''
      : (template?.description ?? ''),
  );
  const [git, setGit] = useState(!!base?.project?.git);
  const [preview, setPreview] = useState<ReleasePreview>();
  const [localDir, setLocalDir] = useState(editing?.working_dir ?? '');
  const directory = git ? (preview?.working_dir ?? '') : localDir;
  const [command, setCommand] = useState<string>();
  const exec = command ?? (base ? releaseCommand(base, directory) : (editing?.exec_start ?? ''));
  const absolute = /^['"]?\//.test(exec.trim());
  const [user, setUser] = useState(
    template?.project?.dynamic_user ? '' : (template?.user ?? (projects ? '' : 'root')),
  );
  const [memory, setMemory] = useState(String(template?.memory_limit_mb ?? ''));
  const [burst, setBurst] = useState(String(template?.restart_max ?? ''));
  const [port, setPort] = useState(String(editing?.project?.settings.port ?? ''));
  const [path, setPath] = useState(template?.project?.settings.health_path ?? '/');
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState('');
  const linked = editing?.websites.length;
  const title = base
    ? t('project.prepare') + ' · ' + base.name
    : editing
      ? t('common.edit') + ' · ' + editing.name
      : t(projects ? 'project.create' : 'sysx.addDaemon');
  const invalidUser =
    projects && (!/^[a-zA-Z0-9_-]{0,64}$/.test(user.trim()) || /^(root|0+)$/i.test(user.trim()));
  const invalidPath =
    projects &&
    (!/^\/[a-zA-Z0-9./_~-]*$/.test(path.trim()) ||
      path.includes('//') ||
      path.split('/').some((s) => s === '.' || s === '..'));
  const invalidName = name !== '' && !/^[a-zA-Z0-9][\w-]{0,47}$/.test(name.trim());
  const taken = !editing && items.some((d) => d.name === name.trim().toLowerCase());
  const occupied =
    projects &&
    port &&
    items.find((d) => d.name !== editing?.name && d.project?.settings.port === Number(port));
  const currentDir = directory.trim().replace(/\/+$/, '') + '/';
  const previousDir = base && base.working_dir.replace(/\/+$/, '') + '/';
  const sameDirectory =
    !!previousDir &&
    !!directory.trim() &&
    (currentDir.startsWith(previousDir) || previousDir.startsWith(currentDir));
  const invalid =
    invalidName ||
    taken ||
    !!occupied ||
    !!sameDirectory ||
    !name.trim() ||
    !exec.trim() ||
    exec.trim().length > 512 ||
    directory.trim().length > 256 ||
    !directory.trim().startsWith('/') ||
    outside(memory, 1048576) ||
    outside(burst, 100) ||
    (projects && (!absolute || !port || outside(port, 65535) || invalidPath || invalidUser));

  async function save() {
    setFailure('');
    setSaving(true);
    const body = {
      description: description.trim(),
      exec_start: exec.trim(),
      runtime,
      working_dir: directory.trim(),
      user: projects ? user.trim() : user.trim() || 'root',
      memory_limit_mb: memory ? Number(memory) : null,
      restart_max: burst ? Number(burst) : null,
      project: projects ? { port: Number(port), health_path: path.trim() } : undefined,
      based_on: base && { name: base.name, revision: base.revision },
      git: git ? preview?.revision : undefined,
    };
    try {
      if (editing) await api.put(daemonPath(editing), { ...body, revision: editing.revision });
      else {
        const result = await api.post<{ task_id?: number }>('/toolbox/daemons', {
          ...body,
          name: name.trim(),
        });
        if (result.task_id) {
          onQueued(result.task_id);
          return;
        }
      }
      toast.success(t('common.changesSaved'));
      onClose();
      await onSaved();
    } catch (e) {
      setFailure(errorMessage(e));
      setSaving(false);
    }
  }
  const confirm = useConfirm();
  const [dirty, setDirty] = useState(false);

  async function requestClose() {
    if (saving) return;
    if (dirty) {
      const ok = await confirm({
        title: t('fs.discard'),
        confirmText: t('common.confirm'),
        destructive: true,
      });
      if (!ok) return;
    }
    onClose();
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) void requestClose();
      }}
    >
      <DialogContent
        drawer
        className="max-w-2xl"
        showCloseButton={!saving}
        aria-describedby={undefined}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <form
          className="flex min-h-0 flex-1 flex-col"
          onChangeCapture={() => setDirty(true)}
          onInputCapture={() => setDirty(true)}
          onSubmit={(event) => {
            event.preventDefault();
            submitButton.current?.click();
          }}
        >
          <DialogBody>
            <fieldset
              disabled={saving}
              className="grid min-w-0 gap-4 rounded-lg border border-border/80 bg-muted/20 p-4 text-sm sm:grid-cols-2 [&_label]:grid [&_label]:content-start [&_label]:gap-1.5 [&_label]:font-medium"
            >
              {base && (
                <div className="space-y-1 rounded-md bg-muted/60 px-3 py-2 text-xs leading-relaxed sm:col-span-2">
                  <p>{t('project.prepareHint')}</p>
                  <p className="font-mono break-all text-muted-foreground">
                    {base.working_dir} · 127.0.0.1:{base.project?.settings.port}
                  </p>
                </div>
              )}
              <label>
                {t('sysx.daemonName')}
                <Input
                  autoFocus={!editing}
                  value={name}
                  disabled={!!editing}
                  maxLength={48}
                  autoComplete="off"
                  aria-invalid={invalidName || taken}
                  onChange={(e) => {
                    setPreview(undefined);
                    setName(e.target.value);
                  }}
                  placeholder="api"
                />
                {taken && (
                  <span className="text-xs text-destructive">{t('project.nameTaken')}</span>
                )}
              </label>
              <label>
                {t('sysx.daemonDesc')}
                <Input
                  value={description}
                  maxLength={120}
                  onChange={(e) => setDescription(e.target.value)}
                />
              </label>
              {projects && !editing && (
                <>
                  <div className="grid grid-cols-2 gap-1 rounded-[8px] bg-muted p-[3px] sm:col-span-2">
                    {[false, true].map((mode) => (
                      <button
                        key={String(mode)}
                        type="button"
                        aria-pressed={git === mode}
                        onClick={() => {
                          if (mode !== git) {
                            setPreview(undefined);
                            setGit(mode);
                          }
                        }}
                        className={
                          git === mode
                            ? 'h-8 cursor-pointer rounded-[6px] bg-card px-3 text-sm font-medium text-foreground shadow-[0_1px_2px_rgba(0,0,0,0.06)] transition-colors dark:bg-accent dark:shadow-none'
                            : 'h-8 cursor-pointer rounded-[6px] px-3 text-sm font-medium text-subtle-foreground transition-colors hover:text-foreground'
                        }
                      >
                        {mode ? 'Git' : t('project.local')}
                      </button>
                    ))}
                  </div>
                  {git && (
                    <Repository
                      name={invalidName || taken ? '' : name.trim()}
                      initial={base?.project?.git}
                      preview={preview}
                      onChange={(value) => {
                        setPreview(value);
                        setFailure('');
                      }}
                    />
                  )}
                </>
              )}
              <label>
                {t('nav.runtimes')}
                <NativeSelect value={runtime} onChange={(event) => setRuntime(event.target.value)}>
                  <NativeSelectOption value="">{t('runtimes.auto')}</NativeSelectOption>
                  {serviceRuntimes.map(({ id, label }) => (
                    <NativeSelectOption key={id} value={id}>
                      {label}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </label>
              <label>
                {t('sysx.daemonCommand')}
                <Input
                  className="font-mono"
                  value={exec}
                  maxLength={512}
                  aria-invalid={exec.length > 512 || (projects && !!exec && !absolute)}
                  onChange={(e) => setCommand(e.target.value)}
                  placeholder={runtimeExample ?? serviceRuntimes[0].example}
                />
              </label>
              {!git && (
                <label>
                  {t('sysx.daemonWorkDir')}
                  <Input
                    className="font-mono"
                    maxLength={256}
                    value={directory}
                    readOnly={!!editing?.project?.git}
                    aria-invalid={
                      !!sameDirectory || (!!directory && !directory.trim().startsWith('/'))
                    }
                    onChange={(e) => setLocalDir(e.target.value)}
                    placeholder={base ? '/srv/' + name : '/srv/api'}
                  />
                  {sameDirectory && (
                    <span className="text-xs text-destructive">{t('project.separateDir')}</span>
                  )}
                </label>
              )}
              <label className={git ? 'sm:col-span-2' : undefined}>
                {t('sysx.daemonUser')}
                <Input
                  className="font-mono"
                  autoComplete="off"
                  value={user}
                  aria-invalid={invalidUser}
                  onChange={(e) => setUser(e.target.value)}
                  placeholder={projects ? t('project.dynamic') : 'root'}
                />
                {invalidUser && (
                  <span className="text-xs text-destructive">{t('project.invalidUser')}</span>
                )}
              </label>
              {projects && (
                <>
                  <p className="text-xs text-muted-foreground sm:col-span-2">
                    {t('project.userHint')}
                  </p>
                  <label>
                    {t('project.port')}
                    <Input
                      type="number"
                      min={1}
                      max={65535}
                      value={port}
                      disabled={!!linked}
                      aria-invalid={!!occupied || outside(port, 65535)}
                      onChange={(e) => setPort(e.target.value)}
                      placeholder={base?.project?.settings.port === 3000 ? '3001' : '3000'}
                    />
                    {occupied && (
                      <span className="text-xs text-destructive">
                        {t('project.portTaken', { name: occupied.name })}
                      </span>
                    )}
                  </label>
                  <label>
                    {t('project.path')}
                    <Input
                      className="font-mono"
                      value={path}
                      maxLength={256}
                      aria-invalid={invalidPath}
                      onChange={(e) => setPath(e.target.value)}
                      placeholder="/health"
                    />
                  </label>
                  <div className="space-y-1 rounded-md bg-muted/60 px-3 py-2 text-xs leading-relaxed text-muted-foreground sm:col-span-2">
                    <code className="text-foreground">HOST=127.0.0.1 · PORT={port || '…'}</code>
                    <p>{t('project.endpointHint')}</p>
                    {!!linked && <p>{t('project.linked')}</p>}
                  </div>
                </>
              )}
              <label>
                {t('sysx.memCap')}
                <Input
                  type="number"
                  min={1}
                  max={1048576}
                  value={memory}
                  aria-invalid={outside(memory, 1048576)}
                  onChange={(e) => setMemory(e.target.value)}
                />
              </label>
              <label>
                {t('sysx.burst')}
                <Input
                  type="number"
                  min={1}
                  max={100}
                  value={burst}
                  aria-invalid={outside(burst, 100)}
                  onChange={(e) => setBurst(e.target.value)}
                />
              </label>
              <p className="text-xs text-muted-foreground sm:col-span-2">{t('sysx.capHint')}</p>
            </fieldset>
            {failure && (
              <Alert role="alert" variant="destructive" className="mt-4 max-h-32 overflow-y-auto">
                <AlertDescription className="break-all">{failure}</AlertDescription>
              </Alert>
            )}
          </DialogBody>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => void requestClose()}
              disabled={saving}
            >
              {t('common.cancel')}
            </Button>
            <AsyncButton
              ref={submitButton}
              disabled={invalid || saving}
              confirm={
                editing
                  ? {
                      title: t('common.save') + ' · ' + editing.name,
                      description: [
                        t('sysx.limitRestart'),
                        ...editing.websites.map((site) => site.domain),
                      ].join(' '),
                    }
                  : undefined
              }
              onClick={save}
            >
              {saving && projects
                ? t('project.checking')
                : t(base ? 'project.prepare' : editing ? 'common.save' : 'common.create')}
            </AsyncButton>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
