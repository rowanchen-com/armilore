import { useEffect, useRef, useState } from 'react';
import { TablePagination } from '@/components/common/table-pagination';
import { NativeInput } from '@/components/ui/native-input';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DialogPresence,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { ProgressBar } from '@/components/ui/progress';
import { Spinner } from '@/components/ui/spinner';
import { useI18n } from '@/hooks/use-i18n';
import { usePageSize } from '@/hooks/use-table-page';
import { errorMessage } from '@/lib/api';
import type { DockerRow } from '@/lib/docker/resources';
import { dockerDetail } from '@/lib/docker/api';
import { formatShortTime, formatTimestamp } from '@/lib/format';
import { BatchImageDialog } from './batch-image-dialog';
import {
  available,
  labels,
  type ImageCheckStatus,
  type Recommendation,
  type Check,
} from '@/lib/docker/image-check';
import { StatusBadge } from '@/components/common/status-badge';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { CancelTask } from '@/components/tasks/task-actions';
import type { DockerOperationProps } from './use-docker-task';

type Entry = { row: DockerRow; id: string; result?: Check };
type Review = { selected: DockerRow[]; checkedImages: Map<string, Recommendation> };
type HostCheck = ImageCheckStatus & {
  start: () => void;
  configure: (hour: number) => void;
  busy: boolean;
  error?: string;
};
type Props = DockerOperationProps & {
  rows: DockerRow[];
  compose?: (name: string, service?: string) => void;
  host?: HostCheck;
};

function problem(result?: Check) {
  return !!result && !available(result) && !['current', 'pinned'].includes(result.state);
}

function eligible(entry: Entry): entry is Entry & { result: Check & Recommendation } {
  const { row, result } = entry;
  return (
    !row.Protected &&
    !row.ComposeProject &&
    ['running', 'exited', 'created'].includes(row.State ?? '') &&
    available(result) &&
    !!result?.image &&
    !!result.image_id &&
    !!result.target &&
    !!result.fingerprint
  );
}

export function ImageCheckDialog({ rows, node, close, submit, pending, compose, host }: Props) {
  const { t } = useI18n();
  const [local, setChecks] = useState<Map<string, Check>>();
  const task = host?.task;
  const checks = local ?? new Map(task?.results.map((item) => [item.id, item]));
  const [scan, setScan] = useState(() =>
    host ? [] : rows.flatMap((row) => (row.ID ? [row.ID] : [])),
  );
  const current = useRef<AbortController | null>(null);
  const [picked, setPicked] = useState(new Set<string>());
  const [filter, setFilter] = useState<'all' | 'updates' | 'failed' | 'unchecked'>('all');
  const [page, setPage] = useState(1);
  const [size, setSize] = usePageSize('containers.imageCheck');
  const [review, setReview] = useState<Review>();
  const background = task?.status === 'running';
  const running = scan.length > 0 || background;
  useEffect(() => {
    if (!scan.length) return;
    const controller = new AbortController();
    current.current = controller;
    const { signal } = controller;
    let i = 0;
    async function inspect() {
      while (i < scan.length && !signal.aborted) {
        const id = scan[i++];
        let result: Check;
        try {
          const data = await dockerDetail<Check>('image_check', id, node, signal);
          result =
            data.id === id && Object.hasOwn(labels, data.state)
              ? data
              : { id, state: 'unknown_manifest' };
        } catch (err) {
          result = { id, state: 'failed', error: errorMessage(err) };
        }
        if (!signal.aborted) setChecks((previous) => new Map(previous).set(id, result));
      }
    }
    void Promise.all(Array.from({ length: Math.min(node ? 2 : 3, scan.length) }, inspect)).then(
      () => {
        if (!signal.aborted) setScan([]);
      },
    );
    return () => controller.abort();
  }, [node, scan]);

  const entries: Entry[] = rows.flatMap((row) =>
    row.ID ? [{ row, id: row.ID, result: checks.get(row.ID) }] : [],
  );
  const updates = entries.filter((entry) => !entry.row.Protected && available(entry.result));
  const failed = entries.filter((entry) => problem(entry.result));
  const unchecked = entries.filter((entry) => !entry.result);
  const filtered = { all: entries, updates, failed, unchecked }[filter];
  const incomplete =
    filter === 'unchecked' || filter === 'failed' ? filtered : [...unchecked, ...failed];
  const completed = background ? task.results.length : entries.length - unchecked.length;
  const total = background ? task.total : entries.length;
  const index = Math.min(page, Math.max(1, Math.ceil(filtered.length / size)));
  const visible = filtered.slice((index - 1) * size, index * size);
  const pageChoices = visible.filter(eligible);
  const all = !!pageChoices.length && pageChoices.every((entry) => picked.has(entry.id));
  const chosen = entries.filter(eligible).filter((entry) => picked.has(entry.id));

  function retry(unfinishedOnly: boolean) {
    const list = unfinishedOnly ? incomplete : entries;
    const remaining = new Map(
      entries.flatMap(({ id, result }) => (result ? [[id, result] as const] : [])),
    );
    for (const { id } of list) remaining.delete(id);
    setChecks(remaining);
    setScan(list.map((e) => e.id));
    setPicked(new Set());
    setPage(1);
    setFilter('all');
  }
  function toggle(items: Entry[], include: boolean) {
    const next = new Set(picked);
    for (const { id } of items) {
      if (include) next.add(id);
      else next.delete(id);
    }
    if (next.size <= 100) setPicked(next);
  }

  const reviewView = review && (
    <BatchImageDialog
      {...review}
      node={node}
      pending={pending}
      submit={submit}
      close={() => setReview(undefined)}
      onQueued={close}
    />
  );
  const checksView = !reviewView && (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent scrollable={false} className="flex max-h-[92dvh] max-w-3xl flex-col gap-3">
        <DialogHeader>
          <DialogTitle>
            {t('containers.checkImages')}
            {node && ' · ' + node.name}
          </DialogTitle>
        </DialogHeader>
        <p className="text-xs leading-relaxed text-muted-foreground">{t('containers.checkHint')}</p>
        {host && (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            {local && <span className="text-muted-foreground">{t('containers.checkRetry')}</span>}
            {task && !local && (
              <>
                <span className="font-medium">#{task.id}</span>
                <StatusBadge status={task.cancelling ? 'cancelling' : task.status} />
                <span className="text-muted-foreground">
                  {formatTimestamp(task.finished_at ?? task.created_at)}
                </span>
              </>
            )}
            <label className="ml-auto flex items-center gap-2">
              {t('containers.checkSchedule')}
              <NativeSelect
                size="sm"
                wrapperClassName="w-fit"
                value={String(host.hour ?? -1)}
                disabled={host.busy}
                onChange={(event) => host.configure(Number(event.target.value))}
              >
                <NativeSelectOption value="-1">{t('common.disabled')}</NativeSelectOption>
                {Array.from({ length: 24 }, (_, hour) => (
                  <NativeSelectOption key={hour} value={hour}>
                    {String(hour).padStart(2, '0')}:00 UTC
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </label>
            {(host.error || (!local && task?.error)) && (
              <p role="alert" className="w-full break-all text-destructive">
                {host.error || task?.error}
              </p>
            )}
          </div>
        )}
        <div
          className="flex min-w-0 flex-wrap items-center gap-2 text-xs tabular-nums"
          role="status"
        >
          {running && <Spinner />}
          <span>
            {completed} / {total}
          </span>
          <ProgressBar
            className="min-w-12 flex-1"
            max={total || 1}
            value={completed}
            aria-label={t('containers.checkImages')}
          />
          {background ? (
            task.cancellable && !task.cancelling && <CancelTask id={task.id} />
          ) : running ? (
            <Button
              size="xs"
              variant="outline"
              onClick={() => {
                current.current?.abort();
                setScan([]);
              }}
            >
              {t('containers.stop')}
            </Button>
          ) : (
            <>
              {(!host || task) && incomplete.length > 0 && (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={host?.busy}
                  onClick={() => retry(true)}
                >
                  {t(filter === 'unchecked' ? 'containers.checkImages' : 'containers.retry')} ·{' '}
                  {incomplete.length}
                </Button>
              )}
              <Button
                size="xs"
                variant="outline"
                disabled={host?.busy}
                onClick={() => (host ? host.start() : retry(false))}
              >
                {t(host && !task ? 'containers.checkImages' : 'common.refresh')}
              </Button>
            </>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              ['all', t('common.viewAll'), entries.length],
              ['updates', t('containers.checkUpdates'), updates.length],
              ['failed', t('common.failed'), failed.length],
              ['unchecked', t('containers.notChecked'), unchecked.length],
            ] as const
          )
            .filter(
              ([key]) =>
                key !== 'unchecked' || filter === key || (!running && unchecked.length > 0),
            )
            .map(([key, label, count]) => (
              <Button
                size="xs"
                variant="filter"
                aria-pressed={filter === key}
                key={key}
                onClick={() => {
                  setFilter(key);
                  setPage(1);
                }}
              >
                {label} · {count}
              </Button>
            ))}
          {!!pageChoices.length && (
            <label className="ml-auto flex items-center gap-2 text-xs">
              <NativeInput
                type="checkbox"
                className="size-4 accent-primary"
                checked={all}
                ref={(input) => {
                  if (input)
                    input.indeterminate = !all && pageChoices.some((e) => picked.has(e.id));
                }}
                disabled={!all && new Set([...picked, ...pageChoices.map((e) => e.id)]).size > 100}
                onChange={() => toggle(pageChoices, !all)}
              />
              {t('fs.selectPage')}
            </label>
          )}
        </div>
        <div className="min-h-0 overflow-y-auto overscroll-contain rounded-lg border">
          {!visible.length && (
            <p className="px-3 py-8 text-center text-sm text-muted-foreground">
              {t('containers.noMatches')}
            </p>
          )}
          <ul className="divide-y">
            {visible.map((entry) => {
              const { row, id, result } = entry;
              const update = available(result);
              const problemFound = problem(result);
              return (
                <li
                  key={id}
                  className="flex min-w-0 flex-wrap items-center gap-2 px-3 py-2.5 text-sm"
                >
                  <label className="flex min-w-0 flex-1 basis-64 items-center gap-3">
                    <NativeInput
                      type="checkbox"
                      className="size-4 shrink-0 accent-primary"
                      aria-label={row.Names || id}
                      disabled={!eligible(entry) || (!picked.has(id) && picked.size >= 100)}
                      checked={picked.has(id)}
                      onChange={(event) => toggle([entry], event.target.checked)}
                    />
                    <span className="grid min-w-0 gap-1">
                      <span className="break-all font-medium">{row.Names || id.slice(0, 12)}</span>
                      <code className="text-xs break-all text-muted-foreground">
                        {result?.image || row.Image}
                        {result?.target && result.target !== result.image && (
                          <span className="text-foreground"> → {result.target}</span>
                        )}
                      </code>
                      {result?.platform && (
                        <span className="flex flex-wrap gap-x-2 text-xs text-muted-foreground">
                          <span>{result.platform}</span>
                          {result.fingerprint && (
                            <code title={result.fingerprint.manifest}>
                              {result.fingerprint.manifest.slice(0, 19)}
                            </code>
                          )}
                          {result.checked_at && <span>{formatShortTime(result.checked_at)}</span>}
                          {result.tag_only && <span>{t('containers.checkTagOnly')}</span>}
                        </span>
                      )}
                      {result?.error && (
                        <span className="text-xs break-words text-destructive">{result.error}</span>
                      )}
                      {update && !eligible(entry) && (
                        <span className="text-xs text-muted-foreground">
                          {row.Protected
                            ? t('containers.protected')
                            : row.ComposeProject
                              ? t('containers.compose') + ' · ' + row.ComposeProject
                              : t('containers.managedOrUnavailable')}
                        </span>
                      )}
                    </span>
                  </label>
                  {update && compose && row.ComposeProject && (
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() => {
                        if (row.ComposeProject) {
                          close();
                          compose(row.ComposeProject, row.ComposeService);
                        }
                      }}
                    >
                      {t('containers.services')}
                    </Button>
                  )}
                  <Badge
                    variant={
                      problemFound
                        ? 'warning'
                        : update
                          ? 'default'
                          : result?.state === 'current'
                            ? 'success'
                            : 'secondary'
                    }
                  >
                    {t(
                      result
                        ? labels[result.state]
                        : running
                          ? 'status.queued'
                          : 'containers.notChecked',
                    )}
                  </Badge>
                </li>
              );
            })}
          </ul>
          {filtered.length > 20 && (
            <TablePagination
              total={filtered.length}
              page={index}
              pageSize={size}
              onPageChange={setPage}
              onPageSizeChange={setSize}
            />
          )}
        </div>
        <DialogFooter className="flex-wrap items-center">
          <span className="mr-auto text-xs text-muted-foreground">
            {t('dk.batch', { count: chosen.length })}
            {picked.size >= 100 && ' · ' + t('containers.batchLimit')}
          </span>
          <Button variant="outline" onClick={close}>
            {t(background ? 'apps.runInBackground' : 'common.close')}
          </Button>
          <Button
            disabled={pending || !chosen.length || running}
            onClick={() =>
              setReview({
                selected: chosen.map((e) => e.row),
                checkedImages: new Map(chosen.map((e) => [e.id, e.result])),
              })
            }
          >
            {t('containers.reviewUpdates')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
  return (
    <>
      <DialogPresence>{checksView}</DialogPresence>
      <DialogPresence>{reviewView}</DialogPresence>
    </>
  );
}
