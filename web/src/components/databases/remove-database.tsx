import { useEffect, useMemo, useState } from 'react';
import { SqlDiagnostics } from './sql-diagnostics';
import { AsyncButton } from '@/components/common/async-button';
import type { SubmittedTask } from '@/lib/tasks/status';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { DialogFooter } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { useI18n } from '@/hooks/use-i18n';
import { api, apiRequest, errorMessage } from '@/lib/api';
import { DatabaseImpact, type Impact } from './database-impact';
import { profileTarget, type DbProfile } from '@/lib/databases/profiles';

interface Review extends Impact {
  revision: string;
  bytes: number;
}

interface Props {
  profile: DbProfile;
  database: string;
  busy: boolean;
  setBusy: (value: boolean) => void;
  onSubmitted: (job: SubmittedTask) => void;
  onCancel: () => void;
}

export function RemoveDatabase({ profile, database, busy, setBusy, onSubmitted, onCancel }: Props) {
  const { t } = useI18n();
  const target = useMemo(
    () => ({ ...profileTarget(profile), created_at: profile.created_at, database }),
    [profile, database],
  );
  const [viewSessions, setViewSessions] = useState(false);
  const [confirmation, setConfirmation] = useState('');
  const [revision, reload] = useState(0);
  const [report, setReport] = useState<Review | { error: string }>();
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void apiRequest<Review>('/databases/ops/drop-db/review', {
      method: 'POST',
      body: JSON.stringify(target),
      signal,
    })
      .then((data) => {
        if (!signal.aborted) setReport(data);
      })
      .catch((e: unknown) => {
        if (!signal.aborted) setReport({ error: errorMessage(e) });
      });
    return () => controller.abort();
  }, [target, revision]);

  const review = report && 'revision' in report ? report : undefined;
  const blocked =
    !review || review.sites.length > 0 || review.schedules.length > 0 || review.sessions > 0;
  function refresh() {
    setReport(undefined);
    setConfirmation('');
    reload((value) => value + 1);
  }
  async function submit() {
    if (!review || blocked || confirmation !== database) return;
    setBusy(true);
    try {
      const result = await api.post<SubmittedTask>('/databases/ops/drop-db', {
        target,
        confirmation,
        revision: review.revision,
      });
      onSubmitted(result);
    } catch (error) {
      refresh();
      throw error;
    } finally {
      setBusy(false);
    }
  }
  if (viewSessions)
    return (
      <>
        <h3 className="font-medium break-all">
          {database} · {t('diag.sessions')}
        </h3>
        <SqlDiagnostics profile={profile} sessionsFor={database} setBusy={setBusy} />
        <DialogFooter>
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => {
              setViewSessions(false);
              refresh();
            }}
          >
            {t('diag.review')}
          </Button>
        </DialogFooter>
      </>
    );
  return (
    <>
      <div className="space-y-4 text-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <strong className="break-all font-mono">{database}</strong>
          <Button variant="outline" size="sm" onClick={refresh} disabled={!report || busy}>
            {t('common.refresh')}
          </Button>
        </div>
        {!report && (
          <div role="status" className="flex items-center gap-2">
            <Spinner />
            {t('common.loading')}
          </div>
        )}
        {report && 'error' in report && (
          <p className="text-destructive" role="alert">
            {report.error}
          </p>
        )}
        {review && (
          <>
            <DatabaseImpact
              busy={busy}
              review={review}
              bytes={review.bytes}
              onSessions={() => setViewSessions(true)}
            />
            <Alert variant="warning">
              <AlertDescription>
                {blocked ? t('dbRemoval.blocked') : t('dbRemoval.warning')}
              </AlertDescription>
            </Alert>
            {!blocked && (
              <label className="grid gap-1.5">
                {t('common.typeToConfirm', { text: database })}
                <Input
                  value={confirmation}
                  onChange={(e) => setConfirmation(e.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                  disabled={busy}
                />
              </label>
            )}
          </>
        )}
      </div>
      <DialogFooter>
        <Button variant="outline" disabled={busy} onClick={onCancel}>
          {t('common.cancel')}
        </Button>
        <AsyncButton
          variant="destructive"
          disabled={busy || blocked || confirmation !== database}
          onClick={submit}
        >
          {t('sql.drop')}
        </AsyncButton>
      </DialogFooter>
    </>
  );
}
