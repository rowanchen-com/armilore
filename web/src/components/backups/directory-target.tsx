import { useState } from 'react';
import { ServerPathField } from '@/components/common/server-path-field';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import {
  Dialog,
  DialogHeader,
  DialogContent,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import type { SubmittedTask } from '@/lib/tasks/status';
import type { RestoreRecord } from './restore';
import { directoryPath, validDirectory, type useDirectoryPlan } from './backup-sources';

export function DirectoryStatus({ plan }: { plan: ReturnType<typeof useDirectoryPlan> }) {
  const { t } = useI18n();
  if (!plan.path) return null;
  const error = plan.valid ? plan.loadError : t('bk.invalidDirectory');
  return (
    <div className="flex flex-wrap items-center gap-1 text-xs" role="status">
      {error ? (
        <span className="break-all text-destructive">{error}</span>
      ) : (
        <span className="text-muted-foreground">
          {t(plan.identity ? 'bk.directoryReady' : 'common.loading')}
        </span>
      )}
      {plan.valid && (plan.identity || error) && (
        <Button type="button" size="xs" variant="link" onClick={plan.refresh}>
          {t('common.refresh')}
        </Button>
      )}
    </div>
  );
}

export function DirectoryExclusions({
  value,
  onChange,
}: {
  value: string;
  onChange: (rules: string) => void;
}) {
  const { t } = useI18n();
  return (
    <details className="min-w-0 text-sm">
      <summary className="cursor-pointer text-muted-foreground hover:text-foreground">
        {t('bk.directoryExcludes')}
        {value.trim() && ' · ' + value.split('\n').filter((v) => v.trim()).length}
      </summary>
      <Textarea
        className="mt-2 font-mono text-xs"
        rows={3}
        maxLength={8192}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-label={t('bk.directoryExcludes')}
        placeholder={'cache\n*.log\nnode_modules'}
      />
      <p className="mt-1 text-xs text-muted-foreground">{t('bk.excludeHint')}</p>
    </details>
  );
}

export function ExclusionList({ rules }: { rules?: string }) {
  const { t } = useI18n();
  if (!rules) return null;
  return (
    <details className="mt-1 max-w-full text-xs text-muted-foreground">
      <summary className="cursor-pointer hover:text-foreground">
        {t('bk.directoryExcludes')} · {rules.split('\n').length}
      </summary>
      <pre className="mt-1 max-h-36 overflow-y-auto whitespace-pre-wrap break-all">{rules}</pre>
    </details>
  );
}

export function DirectoryTarget({
  value,
  onChange,
}: {
  value: string;
  onChange: (v: string) => void;
}) {
  const { t } = useI18n();
  return (
    <div className="min-w-0 flex-1 basis-72 space-y-1.5 text-sm">
      <ServerPathField
        directory
        label={t('bk.directoryPath')}
        value={value}
        onChange={(v) => onChange(v)}
      />
      <p className="text-xs leading-relaxed text-muted-foreground">{t('bk.directoryHint')}</p>
    </div>
  );
}

export function DirectoryRestore({
  record,
  previous,
  close,
  onSubmitted,
}: {
  record: RestoreRecord & { directory_excludes?: string };
  previous: boolean;
  close: () => void;
  onSubmitted: (job: SubmittedTask) => void;
}) {
  const { t } = useI18n();
  const source = record.target_name;
  const split = source.lastIndexOf('/');
  const [parent, setParent] = useState(source.slice(0, split) || '/');
  const [name, setName] = useState(source.slice(split + 1) + '-restore-' + record.id);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const base = directoryPath(parent);
  const target = (base === '/' ? '' : base) + '/' + name;
  const ok =
    (base === '/' || validDirectory(base)) &&
    validDirectory(target) &&
    !name.includes('/') &&
    name.trim() === name &&
    !target.startsWith(source + '/') &&
    !source.startsWith(target + '/');
  async function save() {
    if (!ok || saving) return;
    setSaving(true);
    setError('');
    try {
      const job = await api.post<SubmittedTask>('/backup-records/' + record.id + '/restore', {
        target_name: source,
        sha256: record.sha256,
        restore_directory: target,
      });
      close();
      onSubmitted(job);
    } catch (err) {
      setError(errorMessage(err));
      setSaving(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) close();
      }}
    >
      <DialogContent showCloseButton={!saving} className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('bk.restoreDirectory')}</DialogTitle>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
          className="text-sm"
        >
          <fieldset disabled={saving} className="min-w-0 space-y-4">
            <p className="break-all font-mono">
              #{record.id} · {source}
            </p>
            {previous && (
              <p className="text-amber-800 dark:text-amber-300">{t('bk.previousDirectory')}</p>
            )}
            <ExclusionList rules={record.directory_excludes} />
            <ServerPathField
              label={t('bk.restoreParent')}
              directory
              value={parent}
              onChange={(v) => {
                setParent(v);
                setError('');
              }}
            />
            <label className="grid gap-1.5">
              {t('bk.restoredName')}
              <Input
                required
                maxLength={255}
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  setError('');
                }}
              />
            </label>
            <div className="space-y-1 rounded-md border bg-muted/30 p-3">
              <p className="break-all font-mono">{target}</p>
              <p className="text-xs leading-relaxed text-muted-foreground">
                {t('bk.restoreDirectoryHint')}
              </p>
            </div>
            {error && (
              <p role="alert" className="break-words text-destructive">
                {error}
              </p>
            )}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={close}>
                {t('common.cancel')}
              </Button>
              <Button type="submit" disabled={!ok}>
                {t('bk.restoreDirectory')}
              </Button>
            </DialogFooter>
          </fieldset>
        </form>
      </DialogContent>
    </Dialog>
  );
}
