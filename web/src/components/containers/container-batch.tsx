import { CaretDown } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useI18n } from '@/hooks/use-i18n';
import { useConfirm } from '@/hooks/use-confirm';
import { containerActions, type DockerRow as Item } from '@/lib/docker/resources';
import type { Operation } from '@/lib/docker/forms';

export function ContainerBatchActions({
  selected,
  nodeName,
  pending,
  submit,
  clear,
  replace,
}: {
  selected: Item[];
  nodeName?: string;
  pending: boolean;
  submit: (req: Operation) => Promise<boolean>;
  clear: () => void;
  replace?: () => void;
}) {
  const { t } = useI18n();
  const confirm = useConfirm();
  const available = containerActions.flatMap(([action, key, states]) => {
    const targets = selected.filter((item) => states.some((state) => state === item.State));
    if (!targets.length) return [];
    const title = t(key);
    const danger = action === 'kill' || action === 'remove';
    const run = async () => {
      const message =
        action === 'kill'
          ? t('containers.killHint')
          : action === 'remove'
            ? t('containers.removeWarning')
            : '';
      const names = targets.map((item) => item.Names || item.ID).join(', ');
      const accepted = await confirm({
        title:
          (nodeName ? nodeName + ' · ' : '') +
          title +
          ' · ' +
          t('dk.batch', { count: targets.length }),
        description: [message, names].filter(Boolean).join('\n'),
        confirmText: title,
        destructive: danger || action === 'stop' || action === 'restart',
        typeToConfirm: danger ? String(targets.length) : undefined,
      });
      if (accepted)
        await submit({
          action: 'batch.' + action,
          confirm: 'batch.' + action,
          target: 'containers',
          targets: targets.map((item) => item.ID),
        });
    };
    return [{ action, title, danger, run, count: targets.length }];
  });
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="text-xs font-medium tabular-nums">
        {t('dk.batch', { count: selected.length })}
      </span>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="outline" size="sm" disabled={pending || (!available.length && !replace)}>
            {t('common.actions')} <CaretDown />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          {replace && (
            <DropdownMenuItem onSelect={replace}>{t('containers.replace')}</DropdownMenuItem>
          )}
          {available.map(({ action, title, danger, run, count }) => (
            <DropdownMenuItem
              key={action}
              variant={danger ? 'destructive' : 'default'}
              onSelect={() => void run()}
            >
              {title} <span className="ml-auto pl-4 tabular-nums">{count}</span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <Button size="xs" variant="ghost" onClick={clear} disabled={pending}>
        {t('common.cancel')}
      </Button>
    </div>
  );
}

export type ImageResult = {
  name: string;
  image: string;
  state?: 'changed' | 'current' | 'working' | 'queued' | 'finished' | 'restored';
  image_id?: string;
  blocked_by?: string;
  order: number;
};

export interface BatchResults {
  updates?: Record<string, ImageResult>;
  succeeded: number;
  pending?: string[];
  unverified?: { id: string; reason: string } | null;
  failed: { id: string; error: string }[];
}

export function ContainerBatchReport({
  result,
  rows,
  select,
}: {
  result: BatchResults;
  rows: Item[];
  select?: (ids: string[]) => void;
}) {
  const { t } = useI18n();
  const names = new Map(rows.filter((row) => !row.Protected).map((row) => [row.ID, row.Names]));
  const updates = Object.entries(result.updates ?? {});
  const label = (id: string) => result.updates?.[id]?.name || names.get(id) || id.slice(0, 12);
  const active = updates.find(([, item]) => item.state === 'working');
  const pending = result.pending ?? [];
  const pendingIds = pending.filter((id) => names.has(id));
  const uncertain = result.unverified;
  const ids = result.failed.flatMap(({ id }) => (names.has(id) ? [id] : []));
  return (
    <>
      <span className="tabular-nums">
        {t('common.success')} {result.succeeded} · {t('common.failed')} {result.failed.length}
      </span>
      {active && (
        <span className="max-w-full truncate font-medium" title={active[0]}>
          {active[1].name} → {active[1].image}
        </span>
      )}
      {select && ids.length > 0 && (
        <Button variant="outline" size="xs" onClick={() => select(ids)}>
          {t('containers.selectFailed', { count: ids.length })}
        </Button>
      )}
      {select && pendingIds.length > 0 && (
        <Button variant="outline" size="xs" onClick={() => select(pendingIds)}>
          {t('containers.selectPending')}
        </Button>
      )}
      {uncertain && (
        <div role="alert" className="w-full space-y-1 break-all text-destructive">
          <p>
            {t('containers.unverified', {
              name: label(uncertain.id),
            })}
          </p>
          <p>{uncertain.reason}</p>
        </div>
      )}
      {!!pending.length && (
        <details className="w-full">
          <summary className="cursor-pointer">
            {t('containers.pendingCount', { count: pending.length })}
          </summary>
          <p className="mt-1 max-h-24 overflow-auto break-all text-muted-foreground">
            {pending.map((id) => label(id)).join(', ')}
          </p>
        </details>
      )}
      {result.failed.length > 0 && (
        <ul className="max-h-36 w-full divide-y overflow-auto">
          {result.failed.map(({ id, error }) => (
            <li key={id} className="grid gap-x-3 py-1.5 sm:grid-cols-[minmax(8rem,25%)_1fr]">
              <span className="truncate font-medium" title={id}>
                {label(id)}
              </span>
              <span className="break-all text-destructive">{error}</span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
