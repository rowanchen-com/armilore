import { ArrowLeft, ArrowRight } from '@phosphor-icons/react';
import { AsyncButton } from '@/components/common/async-button';
import { StatusBadge } from '@/components/common/status-badge';
import { CopyButton } from '@/components/common/copy-button';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ProgressBar } from '@/components/ui/progress';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useI18n } from '@/hooks/use-i18n';
import { api } from '@/lib/api';
import { taskTarget } from '@/lib/tasks/actions';
import { formatTimestamp } from '@/lib/format';
import { operationTitle } from './operations';
import type { useSiteBatches } from './use-site-batches';

export function SiteBatchHistory({
  batches,
  groupNames,
}: {
  batches: ReturnType<typeof useSiteBatches>;
  groupNames: Map<number, string>;
}) {
  const { t } = useI18n();
  const {
    current,
    report,
    recent,
    close,
    openReport,
    loading,
    loadError,
    refresh,
    running,
    submitted,
  } = batches;
  const live = report?.status === 'running';
  const done =
    report?.rows.filter((row) => row.stage === 'success' || row.stage === 'failed').length ?? 0;
  const failures = report?.rows.filter((row) => row.stage === 'failed') ?? [];
  const deleting = report?.operation.action === 'delete';
  const title = report ? t(operationTitle(report.operation)) : t('siteBatch.history');
  const op = report?.operation;
  const runtime = op && 'php' in op ? op.php?.split(':')[1] : undefined;
  function retry(stage: 'pending' | 'failed') {
    if (!report?.retryable || running || loading || loadError) return null;
    const count = report.rows.filter((row) => row.stage === stage && !row.retried_by).length;
    if (!count) return null;
    const label = t(stage === 'pending' ? 'siteBatch.continue' : 'siteBatch.retry');
    const token = deleting ? 'DELETE ' + count : undefined;
    return (
      <AsyncButton
        size="sm"
        variant={deleting ? 'destructive' : 'outline'}
        confirm={{
          title: label + ' · ' + title + ' (' + count + ')',
          description: t(
            deleting
              ? 'siteBatch.deleteHint'
              : op?.action === 'group'
                ? 'siteGroup.moveHint'
                : 'siteBatch.background',
          ),
          destructive: deleting,
          typeToConfirm: token,
        }}
        onClick={async () => {
          const res = await api.post<{ task_id: number }>(
            '/websites/batches/' + report.id + '/retry',
            { stage, count, confirm: token },
          );
          submitted(res.task_id);
        }}
      >
        {label} ({count})
      </AsyncButton>
    );
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent scrollable={false} className="flex max-h-[88dvh] max-w-2xl flex-col">
        <DialogHeader>
          <DialogTitle className="flex flex-wrap items-center gap-2">
            {current && (
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={t('siteBatch.history')}
                onClick={() => openReport()}
              >
                <ArrowLeft />
              </Button>
            )}
            {title} {current && '#' + current}
            {report && <StatusBadge status={report.cancelling ? 'cancelling' : report.status} />}
          </DialogTitle>
        </DialogHeader>
        {loadError && (
          <p role="alert" className="mb-2 text-sm text-destructive">
            {loadError}
          </p>
        )}
        {loading && (current ? !report : !recent.length) && <p>{t('common.loading')}</p>}
        {report && (
          <div className="space-y-2 pb-3 text-xs">
            {op && 'group_id' in op && (
              <p className="wrap-anywhere">
                {t('siteGroup.title')} ·{' '}
                {op.group_id
                  ? (groupNames.get(op.group_id) ?? '#' + op.group_id)
                  : t('siteGroup.none')}
              </p>
            )}
            {op?.action === 'maintenance' && (
              <p className="wrap-anywhere">
                {op.maintenance.message} · Retry-After {op.maintenance.retry_minutes * 60}s
              </p>
            )}
            {op?.action === 'certificate' && (
              <p className="wrap-anywhere">
                {t('web.cert')} #{op.certificate_id} ·{' '}
                {t(op.force_https ? 'web.redirect' : 'siteBatch.http')} ·{' '}
                <code>{op.fingerprint}</code>
              </p>
            )}
            <div className="flex flex-wrap items-center gap-2 tabular-nums" role="status">
              {op?.action === 'create' && op.kind !== 'php' && (
                <Badge variant="outline">
                  {t(op.kind === 'proxy' ? 'web.typeProxy' : 'web.typeStatic')}
                </Badge>
              )}
              {runtime && (
                <Badge variant="outline">
                  PHP{' '}
                  {op?.action === 'php' && op.binding && op.binding.source.split(':')[1] + ' → '}
                  {runtime}
                </Badge>
              )}
              <span>
                {done} / {report.rows.length}
              </span>
              <span>
                {t('common.success')} {done - failures.length}
              </span>
              <span>
                {t('common.failed')} {failures.length}
              </span>
              {failures.length > 0 && (
                <CopyButton
                  variant="ghost"
                  size="xs"
                  showLabel
                  className="ml-auto"
                  text={failures.map((row) => [row.domain, row.error].join('\t')).join('\n')}
                />
              )}
            </div>
            {live && (
              <ProgressBar
                aria-label={title}
                value={done}
                max={report.rows.length}
              />
            )}
          </div>
        )}
        <div className="min-h-0 divide-y overflow-y-auto rounded-md border text-sm">
          {!current && !recent.length && !loading && !loadError && (
            <p className="p-6 text-center text-muted-foreground">{t('common.empty')}</p>
          )}
          {!current &&
            recent.map((task) => (
              <button
                key={task.id}
                type="button"
                onClick={() => openReport(task.id)}
                className="flex w-full cursor-pointer flex-wrap items-center gap-2 px-3 py-2 text-left hover:bg-muted"
              >
                <span className="text-xs text-muted-foreground">#{task.id}</span>
                <span className="min-w-32 flex-1 wrap-anywhere">{taskTarget(task, t)}</span>
                <span className="text-xs text-muted-foreground">
                  {formatTimestamp(task.created_at)}
                </span>
                <StatusBadge status={task.status} />
                <ArrowRight className="size-3.5" />
              </button>
            ))}
          {report?.rows.map((row) => (
            <div key={row.domain} className="grid gap-1.5 px-3 py-2">
              <div className="flex flex-wrap items-center gap-2">
                {row.line !== null && (
                  <span className="text-xs text-muted-foreground">#{row.line}</span>
                )}
                <span className="min-w-28 flex-1 font-medium wrap-anywhere">{row.domain}</span>
                {row.retried_by && (
                  <Button size="xs" variant="link" onClick={() => openReport(row.retried_by!)}>
                    #{row.retried_by}
                    <ArrowRight className="size-3" />
                  </Button>
                )}
                {!live && (row.stage === 'pending' || row.stage === 'running') ? (
                  <Badge variant={row.stage === 'pending' ? 'secondary' : 'warning'}>
                    {t(row.stage === 'running' ? 'siteBatch.unknown' : 'siteBatch.skipped')}
                  </Badge>
                ) : (
                  <StatusBadge status={row.stage} />
                )}
              </div>
              {row.error && (
                <p className="text-xs whitespace-pre-wrap text-destructive wrap-anywhere">
                  {row.error}
                </p>
              )}
            </div>
          ))}
        </div>
        <DialogFooter className="flex-wrap">
          <Button
            variant="ghost"
            size="sm"
            className="mr-auto"
            disabled={loading}
            onClick={refresh}
          >
            {t('common.refresh')}
          </Button>
          {live && report?.cancellable && !report.cancelling && !loadError && (
            <AsyncButton
              size="sm"
              variant="outline"
              confirm={{
                title: t('tkx.cancel') + ' #' + report.id,
                description: t('siteBatch.cancelHint'),
                destructive: true,
              }}
              onClick={async () => {
                await api.post('/tasks/' + report.id + '/cancel', {});
                refresh();
              }}
            >
              {t('tkx.cancel')}
            </AsyncButton>
          )}
          {retry('failed')}
          {retry('pending')}
          <Button size="sm" variant="outline" onClick={close}>
            {t('common.close')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
