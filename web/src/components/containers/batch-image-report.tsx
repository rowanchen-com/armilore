import { Badge } from '@/components/ui/badge';
import { useI18n } from '@/hooks/use-i18n';
import type { BatchResults } from './container-batch';

const outcomes = {
  changed: 'containers.switched',
  current: 'containers.sameImage',
  finished: 'containers.finished',
  restored: 'containers.restored',
  queued: 'status.queued',
  working: 'status.running',
} as const;

export function BatchImageReport({ result, running }: { result: BatchResults; running: boolean }) {
  const { t } = useI18n();
  const rows = Object.entries(result.updates ?? {}).sort(([, a], [, b]) => a.order - b.order);
  const failures = new Map(result.failed.map(({ id, error }) => [id, error]));
  const changed = rows.filter(([, item]) => item.state === 'changed').length;
  const current = rows.filter(([, item]) => item.state === 'current').length;
  const finished = rows.filter(([, item]) => item.state === 'finished').length;
  const restored = rows.filter(([, item]) => item.state === 'restored').length;
  const queued = rows.filter(([, item]) => item.state === 'queued').length;
  return (
    <div className="min-w-0 text-sm">
      <div className="flex flex-wrap items-center gap-2 pb-3 tabular-nums">
        {!!changed && (
          <Badge variant="success">
            {t('containers.switched')} {changed}
          </Badge>
        )}
        {!!current && (
          <Badge variant="secondary">
            {t('containers.sameImage')} {current}
          </Badge>
        )}
        {!!finished && (
          <Badge variant="success">
            {t('containers.finished')} {finished}
          </Badge>
        )}
        {!!restored && (
          <Badge variant="success">
            {t('containers.restored')} {restored}
          </Badge>
        )}
        <Badge variant={failures.size ? 'destructive' : 'secondary'}>
          {t('common.failed')} {failures.size}
        </Badge>
        {!!queued && (
          <Badge variant="outline">
            {t('status.queued')} {queued}
          </Badge>
        )}
        {result.unverified && <Badge variant="warning">{t('containers.unconfirmed')} 1</Badge>}
        {!!result.pending?.length && (
          <Badge variant="outline">
            {t('containers.pendingCount', { count: result.pending.length })}
          </Badge>
        )}
      </div>
      <ol className="divide-y rounded-lg border">
        {rows.map(([id, item]) => {
          const error = failures.get(id);
          const unsure = result.unverified?.id === id;
          const blocker = item.blocked_by && result.updates?.[item.blocked_by];
          const working = running && item.state === 'working';
          const label = unsure
            ? 'containers.unconfirmed'
            : failures.has(id)
              ? 'common.failed'
              : item.state
                ? outcomes[item.state]
                : 'siteBatch.skipped';
          return (
            <li
              key={id}
              className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5"
            >
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="break-all font-medium">{item.name}</span>
                  <code className="text-xs text-muted-foreground" title={id}>
                    {id.slice(0, 12)}
                  </code>
                </div>
                <div className="mt-1 break-all font-mono text-xs text-muted-foreground">
                  {item.image}{' '}
                  {item.image_id && (
                    <span title={item.image_id}>
                      · {item.image_id.replace('sha256:', '').slice(0, 12)}
                    </span>
                  )}
                </div>
              </div>
              <Badge
                dot
                variant={
                  unsure
                    ? 'warning'
                    : failures.has(id)
                      ? 'destructive'
                      : working
                        ? 'default'
                        : item.state === 'changed' ||
                            item.state === 'finished' ||
                            item.state === 'restored'
                          ? 'success'
                          : 'secondary'
                }
              >
                {t(label)}
              </Badge>
              {unsure && (
                <p className="w-full break-words text-warning">
                  {t('containers.unverified', { name: item.name })} {result.unverified?.reason}
                </p>
              )}
              {blocker && (
                <p className="w-full break-words text-muted-foreground">
                  {t('containers.imageGroupSkipped', { name: blocker.name })}
                </p>
              )}
              {error && <p className="w-full break-words text-destructive">{error}</p>}
            </li>
          );
        })}
      </ol>
      {!!changed && <p className="mt-3 text-muted-foreground">{t('containers.ready')}</p>}
    </div>
  );
}
