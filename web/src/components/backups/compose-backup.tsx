import { useState } from 'react';
import { ArrowsClockwise } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import {
  Dialog,
  DialogHeader,
  DialogContent,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { useI18n } from '@/hooks/use-i18n';
import { useRequestReview } from '@/hooks/use-request-review';
import { api, errorMessage } from '@/lib/api';
import { dockerState } from '@/lib/docker/resources';
import { formatBytes } from '@/lib/format';
import { ProjectStorage } from './project-backup';
import type { RestoreRecord } from './restore';
import type { SubmittedTask } from '@/lib/tasks/status';

import { composePlanPath, type useComposePlan } from './use-compose-plan';

export function ComposeTarget({
  value,
  onChange,
}: {
  value: string;
  onChange: (name: string) => void;
}) {
  const { t } = useI18n();
  const {
    review: names,
    error,
    refresh,
    loading,
  } = useRequestReview<string[]>(composePlanPath, true);
  return (
    <div className="min-w-0 flex-1 basis-56">
      <div className="flex items-center gap-1">
        <NativeSelect
          wrapperClassName="min-w-0 flex-1"
          aria-label={t('bk.scopeCompose')}
          value={value}
          disabled={loading}
          onChange={(e) => onChange(e.target.value)}
        >
          <NativeSelectOption value="" disabled>
            {loading
              ? t('common.loading')
              : names?.length === 0
                ? t('bk.noCompose')
                : t('bk.pickCompose')}
          </NativeSelectOption>
          {value && !names?.includes(value) && (
            <NativeSelectOption value={value} disabled>
              {value}
            </NativeSelectOption>
          )}
          {names?.map((name) => (
            <NativeSelectOption key={name} value={name}>
              {name}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <Button
          aria-label={t('common.refresh')}
          variant="ghost"
          size="icon-sm"
          type="button"
          disabled={loading}
          onClick={refresh}
        >
          <ArrowsClockwise className="size-4" />
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

export function ComposePreview({
  plan,
  disabled,
}: {
  plan: ReturnType<typeof useComposePlan>;
  disabled: boolean;
}) {
  const { t } = useI18n();
  const { review, loading, error, refresh } = plan;
  if (!review && !loading && !error) return null;
  return (
    <div
      className="min-w-0 basis-full space-y-2 rounded-lg border bg-muted/30 p-3 text-sm wrap-anywhere"
      aria-live="polite"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        {review ? (
          <strong className="font-medium tabular-nums">
            {review.name} · {formatBytes(review.bytes)}
          </strong>
        ) : loading ? (
          <span className="flex items-center gap-2">
            <Spinner />
            {t('apps.checkDirectory')}
          </span>
        ) : (
          <span>{t('bk.scopeCompose')}</span>
        )}
        <Button
          type="button"
          variant="ghost"
          size="xs"
          disabled={disabled || loading}
          onClick={refresh}
        >
          <ArrowsClockwise className="size-3.5" />
          {t('common.refresh')}
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      {review && (
        <>
          <div>
            {t('bk.composeMembers', {
              count: review.members.length,
              running: review.members.filter((m) => m.status === 'running').length,
            })}
          </div>
          {review.members.length > 0 && (
            <ul className="max-h-32 divide-y overflow-auto">
              {review.members.map((m) => (
                <li key={m.name} className="flex items-center justify-between gap-2 py-1">
                  <span>
                    {m.service} · <span className="font-mono text-muted-foreground">{m.name}</span>
                  </span>
                  <span>{dockerState(m.status, t)}</span>
                </li>
              ))}
            </ul>
          )}
          <ProjectStorage review={review} />
          <p>{t('bk.composePause')}</p>
          <p className="text-muted-foreground">{t('bk.composeScope')}</p>
        </>
      )}
    </div>
  );
}

export function ComposeRestore({
  record,
  close,
  onSubmitted,
}: {
  record: RestoreRecord;
  close: () => void;
  onSubmitted: (job: SubmittedTask) => void;
}) {
  const { t } = useI18n();
  const source = record.target_name;
  const [name, setName] = useState(source.slice(0, 92) + '-restore');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const valid = /^[a-z0-9][a-z0-9_-]{0,99}$/.test(name) && name !== source;
  async function save() {
    if (!valid || saving) return;
    setSaving(true);
    setError('');
    try {
      const job = await api.post<SubmittedTask>(
        '/backup-records/' + record.id + '/restore',
        {
          target_name: source,
          sha256: record.sha256,
          compose_target: name,
        },
        true,
      );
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
          <DialogTitle>{t('bk.restoreCompose')}</DialogTitle>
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
              {source} · #{record.id}
            </p>
            <label className="block space-y-2">
              <span>{t('bk.newCompose')}</span>
              <Input
                value={name}
                className="font-mono"
                maxLength={100}
                onChange={(e) => {
                  setName(e.target.value);
                  setError('');
                }}
                aria-invalid={!valid}
              />
            </label>
            {!valid && <p className="text-destructive">{t('bk.composeNameHint')}</p>}
            <p className="leading-relaxed text-muted-foreground">{t('bk.composeRestoreHint')}</p>
            {error && (
              <p role="alert" className="wrap-anywhere text-destructive">
                {error}
              </p>
            )}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={close}>
                {t('common.cancel')}
              </Button>
              <Button type="submit" disabled={!valid}>
                {t('bk.restoreCompose')}
              </Button>
            </DialogFooter>
          </fieldset>
        </form>
      </DialogContent>
    </Dialog>
  );
}
