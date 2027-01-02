import { useEffect, useState } from 'react';
import { TablePagination } from '@/components/common/table-pagination';
import { NativeInput } from '@/components/ui/native-input';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { useI18n } from '@/hooks/use-i18n';
import { usePageSize } from '@/hooks/use-table-page';
import { dockerDetail, dockerList } from '@/lib/docker/api';
import { resourceStatus, type DockerRow, type PruneAction } from '@/lib/docker/resources';
import { errorMessage } from '@/lib/api';
import { taskAction } from '@/lib/tasks/actions';
import type { DockerOperationProps } from './use-docker-task';

const warnings = {
  'image.prune': 'containers.prunePreview',
  'container.prune': 'containers.cleanContainers',
  'volume.prune': 'containers.cleanVolumes',
  'network.prune': 'containers.cleanNetworks',
  'builder.prune': 'containers.cleanCache',
} as const;
type Props = DockerOperationProps & { action: PruneAction };
type Candidate = DockerRow & { ID: string };

export function DockerPruneDialog({ action, node, pending, submit, close }: Props) {
  const { t } = useI18n();
  const cache = action === 'builder.prune';
  const [days, setDays] = useState(7);
  const [rows, setRows] = useState<Candidate[]>();
  const [error, setError] = useState('');
  const [chosen, setChosen] = useState<string[]>([]);
  const [revision, setRevision] = useState(0);
  const title = taskAction(action, t);

  useEffect(() => {
    if (cache) return;
    const abort = new AbortController();
    const { signal } = abort;
    async function candidates() {
      if (action !== 'image.prune') {
        const data = await dockerDetail<{ items: Candidate[] }>(
          'prune_candidates',
          action,
          node,
          signal,
        );
        return data.items;
      }
      const result = await dockerList('images', node, signal);
      const images = result.images;
      if (
        !result.writable ||
        !result.image_tools ||
        !images ||
        images.some((row) => row.Dangling === undefined)
      )
        throw new Error(result.error || t('containers.imageUnknown'));
      const distinct = new Map<string, Candidate>();
      for (const row of images) {
        if (row.ID && row.Dangling) distinct.set(row.ID, { ...row, ID: row.ID });
      }
      return [...distinct.values()];
    }
    candidates()
      .then((items) => {
        if (!signal.aborted) setRows(items);
      })
      .catch((err: unknown) => {
        if (!signal.aborted) setError(errorMessage(err));
      });
    return () => abort.abort();
  }, [action, cache, node, revision, t]);

  function refresh() {
    setRows(undefined);
    setError('');
    setChosen([]);
    setRevision((n) => n + 1);
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) close();
      }}
    >
      <DialogContent className="max-w-xl" showCloseButton={!pending}>
        <DialogHeader>
          <DialogTitle>
            {title}
            {node && ' · ' + node.name}
          </DialogTitle>
          <p className="mt-1 text-sm text-muted-foreground">{t(warnings[action])}</p>
        </DialogHeader>
        {cache ? (
          <label className="grid gap-2 text-sm">
            {t('containers.cacheAge')}
            <NativeSelect
              disabled={pending}
              value={days}
              onChange={(event) => setDays(Number(event.target.value))}
            >
              {[1, 7, 30].map((n) => (
                <NativeSelectOption key={n} value={n}>
                  {t('containers.cacheDays', { days: n })}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </label>
        ) : rows?.length ? (
          <PruneCandidates
            rows={rows}
            isVolume={action === 'volume.prune'}
            chosen={chosen}
            setChosen={setChosen}
            pending={pending}
          />
        ) : (
          <p
            role={error ? 'alert' : 'status'}
            className="rounded-md bg-muted p-5 text-center text-sm break-words"
          >
            {error || t(rows ? 'common.empty' : 'common.loading')}
          </p>
        )}
        <DialogFooter>
          {!cache && (
            <Button
              variant="outline"
              className="mr-auto"
              disabled={pending || (!rows && !error)}
              onClick={refresh}
            >
              {t('common.refresh')}
            </Button>
          )}
          <Button variant="outline" disabled={pending} onClick={close}>
            {t('common.cancel')}
          </Button>
          <Button
            variant="destructive"
            disabled={pending || (!cache && (!chosen.length || !!error))}
            onClick={() =>
              void submit(
                {
                  action,
                  target: 'system',
                  confirm: action,
                  ...(cache ? { value: String(days * 24) + 'h' } : { targets: chosen }),
                },
                { onQueued: close },
              )
            }
          >
            {cache ? title : t('common.delete') + ' (' + chosen.length + ')'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function PruneCandidates({
  rows,
  isVolume,
  chosen,
  setChosen,
  pending,
}: {
  rows: Candidate[];
  isVolume: boolean;
  chosen: string[];
  setChosen: (ids: string[]) => void;
  pending: boolean;
}) {
  const { t } = useI18n();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = usePageSize('containers.prune');
  const [query, setQuery] = useState('');
  const search = query.trim().toLowerCase();
  const filtered = search
    ? rows.filter((row) =>
        [row.ID, row.Name, row.Driver, row.Image, row.Mountpoint].some((value) =>
          value?.toLowerCase().includes(search),
        ),
      )
    : rows;
  const pageRows = filtered.slice((page - 1) * pageSize, page * pageSize);
  const selected = new Set(chosen);
  const ids = pageRows.map((row) => row.ID);
  const add = ids.filter((id) => !selected.has(id));
  const all = ids.length > 0 && !add.length;
  return (
    <div className="overflow-hidden rounded-md border">
      <div className="flex flex-wrap items-center gap-3 bg-muted px-3 py-2 text-sm">
        {!isVolume && (
          <label className="flex items-center gap-2">
            <NativeInput
              type="checkbox"
              checked={all}
              disabled={pending || !ids.length || chosen.length + add.length > 100}
              onChange={() =>
                setChosen(all ? chosen.filter((id) => !ids.includes(id)) : [...chosen, ...add])
              }
            />
            {t('dk.selectPage')}
          </label>
        )}
        <Input
          type="search"
          className="min-w-32 flex-1"
          value={query}
          disabled={pending}
          aria-label={t('containers.pruneSearch')}
          placeholder={t('containers.pruneSearch')}
          onChange={(event) => {
            setQuery(event.target.value);
            setChosen([]);
            setPage(1);
          }}
        />
        <span className="tabular-nums">
          {chosen.length} / {filtered.length}
        </span>
        {filtered.length > 100 && (
          <span className="text-xs text-muted-foreground">{t('containers.batchLimit')}</span>
        )}
      </div>
      <div key={page + ':' + pageSize} className="max-h-[38vh] divide-y overflow-auto">
        {!filtered.length && (
          <p role="status" className="p-5 text-center text-sm text-muted-foreground">
            {t('common.empty')}
          </p>
        )}
        {pageRows.map((row) => {
          const id = row.ID;
          const checked = selected.has(id);
          const description = [
            row.Image,
            row.State && resourceStatus(row, t),
            row.Driver,
            row.CreatedAt,
            row.Mountpoint,
          ]
            .filter(Boolean)
            .join(' · ');
          return (
            <label
              key={id}
              className="flex cursor-pointer items-center gap-3 px-3 py-2 text-sm hover:bg-accent"
            >
              <NativeInput
                type="checkbox"
                disabled={pending || (!checked && chosen.length >= 100)}
                checked={checked}
                onChange={() =>
                  setChosen(checked ? chosen.filter((item) => item !== id) : [...chosen, id])
                }
              />
              <span className="min-w-0 flex-1">
                {row.Name && <span className="mr-2 font-medium break-all">{row.Name}</span>}
                <code className="break-all" title={id}>
                  {isVolume ? id : id.replace(/^sha256:/, '').slice(0, 12)}
                </code>
                <span className="block truncate text-xs text-muted-foreground" title={description}>
                  {description}
                </span>
              </span>
              {row.Size && <span className="tabular-nums">{row.Size}</span>}
            </label>
          );
        })}
      </div>
      {filtered.length > 20 && (
        <TablePagination
          total={filtered.length}
          page={page}
          pageSize={pageSize}
          onPageChange={setPage}
          onPageSizeChange={setPageSize}
        />
      )}
    </div>
  );
}
