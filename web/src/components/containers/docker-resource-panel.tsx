import { useMemo } from 'react';
import { Package as Boxes, Cloud } from '@phosphor-icons/react';
import { SearchField } from '@/components/common/search-field';
import { StatusBadge } from '@/components/common/status-badge';
import { TablePagination } from '@/components/common/table-pagination';
import { Button } from '@/components/ui/button';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Spinner } from '@/components/ui/spinner';
import { useI18n } from '@/hooks/use-i18n';
import type { AgentTarget } from '@/lib/agent-target';
import type { DockerList } from '@/lib/docker/api';
import { available } from '@/lib/docker/image-check';
import { containerCounts, pruneActions, type DockerResource } from '@/lib/docker/resources';
import { formatShortTime, formatTimestamp } from '@/lib/format';
import { taskAction } from '@/lib/tasks/actions';
import { ContainerBatchActions } from './container-batch';
import { ContainerListControls } from './container-list-controls';
import { DockerResourceTable } from './docker-resource-table';
import { ReplacementReview } from './replacement-review';
import type { useContainerSamples } from './use-container-samples';
import type { useContainerView } from './use-container-view';
import type { useDockerDialogs } from './use-docker-dialogs';
import type { useDockerRows } from './use-docker-rows';
import type { useDockerTask } from './use-docker-task';
import type { useVolumeSizes } from './use-volume-sizes';

const searchLabels = {
  containers: 'containers.serviceFilter',
  images: 'containers.imageFilter',
  networks: 'containers.networkFilter',
  volumes: 'containers.volumeFilter',
  compose: 'containers.composeFilter',
} as const;

interface Props {
  tab: DockerResource;
  node?: AgentTarget;
  localAdmin: boolean;
  result: DockerList;
  loading: boolean;
  warning: boolean;
  list: ReturnType<typeof useDockerRows>;
  selectable: boolean;
  view: ReturnType<typeof useContainerView>;
  showStats: boolean;
  report: ReturnType<typeof useContainerSamples>['data'];
  volumeSizes: ReturnType<typeof useVolumeSizes>;
  tasks: ReturnType<typeof useDockerTask>;
  dialogs: ReturnType<typeof useDockerDialogs>;
  onMenu: (open: boolean) => void;
}

export function DockerResourcePanel({
  tab,
  node,
  localAdmin,
  result,
  loading,
  warning,
  list,
  selectable,
  view,
  showStats,
  report,
  volumeSizes,
  tasks,
  dialogs,
  onMenu,
}: Props) {
  const { t } = useI18n();
  const { submit, pending, active } = tasks;
  const {
    actions,
    imageChecks,
    setArchivesOpen,
    setBatchImages,
    setDetail,
    setImageOp,
    setPorts,
    setProject,
    setPrune,
    setRegistries,
    setSnapshotsOpen,
    setTemplatesOpen,
  } = dialogs;
  const {
    rows,
    query,
    search,
    filter,
    filtered,
    visible,
    order,
    selected,
    selectedIds,
    changeFilter,
    changeSort,
    checkItems,
    clear,
    pagination,
  } = list;

  const containers = result.containers;
  const counts = useMemo(() => containers && containerCounts(containers), [containers]);
  const lastCheck = imageChecks.task;
  const checkRows = useMemo(() => rows.filter((row) => !row.Protected), [rows]);
  const targets = (selected.length ? selected : filtered).filter((row) => !row.Protected);
  const updates = useMemo(() => {
    const live = new Set(checkRows.map((row) => row.ID));
    return new Map(
      lastCheck?.results
        .filter((item) => live.has(item.id) && available(item))
        .map((item) => [item.id, item]),
    );
  }, [lastCheck, checkRows]);
  const canPrune = !warning && result.writable && (!node || !!result.scoped_prune);
  const pruneAction = tab !== 'compose' ? pruneActions[tab] : undefined;
  const hidden = new Set(view.hidden);
  if (!showStats) hidden.add('containers.stats');

  return (
    <>
      {tab === 'containers' && !!result.replacements?.length && (
        <ReplacementReview
          tickets={result.replacements}
          batch={!!result.container_tools?.batch_replace}
          containers={result.containers ?? []}
          node={node}
          submit={submit}
          pending={!result.writable || pending || loading || warning}
        />
      )}
      {node && !result.manage && tab !== 'compose' && (
        <p className="px-card text-xs text-muted-foreground">{t('containers.nodeUpgrade')}</p>
      )}
      {!result.writable && !node && (
        <p className="px-card text-xs text-muted-foreground">{t('containers.readOnly')}</p>
      )}
      <div className="flex flex-wrap items-center gap-2 px-card py-3">
        <SearchField
          label={t(searchLabels[tab])}
          className="max-w-xs"
          value={query}
          onChange={(value) => changeFilter(filter, value)}
        />
        {localAdmin && tab === 'compose' && (
          <Button variant="outline" disabled={pending} onClick={() => setTemplatesOpen(true)}>
            <Boxes />
            {t('dk.templates')}
          </Button>
        )}
        {localAdmin && tab === 'images' && (
          <Button variant="outline" disabled={pending} onClick={() => setRegistries(true)}>
            <Cloud />
            {t('dk.registry')}
          </Button>
        )}
        {tab === 'volumes' && result.writable && result.volume_snapshots && (
          <Button variant="outline" disabled={pending} onClick={() => setSnapshotsOpen(true)}>
            {t('containers.volumeSnapshots')}
          </Button>
        )}
        {tab === 'compose' && result.writable && result.compose_history && (
          <Button variant="outline" disabled={pending} onClick={() => setArchivesOpen(true)}>
            {t('containers.archivedProjects')}
          </Button>
        )}
        {tab === 'containers' && (
          <ContainerListControls
            view={view}
            stats={!!result.batch_stats}
            counts={counts}
            filter={filter}
            onFilter={changeFilter}
          />
        )}
        {selectable && result.container_tools?.image_check && (
          <div className="flex max-w-full flex-wrap items-center gap-1">
            <Button
              variant="outline"
              disabled={
                loading ||
                pending ||
                imageChecks.busy ||
                (!targets.length && !!(selected.length || search || filter || node))
              }
              onClick={() => imageChecks.start(targets, !selected.length && !search && !filter)}
            >
              {imageChecks.busy && <Spinner />}
              {t('containers.checkImages')} · {targets.length}
            </Button>
            {imageChecks.canConfigure && !lastCheck && (
              <Button
                variant="ghost"
                disabled={imageChecks.busy}
                onClick={() => imageChecks.last(checkRows)}
              >
                {t('containers.checkSchedule')}
              </Button>
            )}
            {lastCheck && (
              <Button
                variant="ghost"
                disabled={imageChecks.busy}
                title={formatTimestamp(lastCheck.finished_at ?? lastCheck.created_at)}
                onClick={() => imageChecks.last(checkRows)}
              >
                {lastCheck.status === 'running' ? (
                  <>
                    <Spinner />
                    {lastCheck.results.length} / {lastCheck.total}
                  </>
                ) : (
                  <>
                    {t('containers.checkReport')}
                    {lastCheck.status !== 'success' && <StatusBadge status={lastCheck.status} />}
                    {updates.size > 0 && (
                      <span>
                        {t('containers.checkUpdates')} {updates.size}
                      </span>
                    )}
                  </>
                )}
              </Button>
            )}
          </div>
        )}
        {tab === 'volumes' && rows.some((row) => row.Usage !== undefined) && (
          <>
            <NativeSelect
              wrapperClassName="w-fit"
              aria-label={t('containers.imageUsage')}
              value={filter}
              onChange={(e) => changeFilter(e.target.value)}
            >
              <NativeSelectOption value="">{t('containers.allVolumes')}</NativeSelectOption>
              <NativeSelectOption value="used">{t('containers.imageUsed')}</NativeSelectOption>
              <NativeSelectOption value="unused">{t('containers.imageUnused')}</NativeSelectOption>
            </NativeSelect>
            {result.writable && (
              <Button
                variant="outline"
                disabled={pending || loading || volumeSizes.loading}
                onClick={volumeSizes.scan}
              >
                {volumeSizes.loading && <Spinner />}
                {t('containers.measureVolumes')}
                {volumeSizes.time != null && (
                  <time
                    className="text-xs text-muted-foreground"
                    title={formatTimestamp(volumeSizes.time)}
                  >
                    {formatShortTime(volumeSizes.time)}
                  </time>
                )}
              </Button>
            )}
          </>
        )}
        {tab === 'images' && result.image_tools && (
          <>
            <NativeSelect
              wrapperClassName="w-fit"
              aria-label={t('containers.imageUsage')}
              value={filter}
              onChange={(e) => changeFilter(e.target.value)}
            >
              <NativeSelectOption value="">{t('containers.allImages')}</NativeSelectOption>
              <NativeSelectOption value="used">{t('containers.imageUsed')}</NativeSelectOption>
              <NativeSelectOption value="unused">{t('containers.imageUnused')}</NativeSelectOption>
              <NativeSelectOption value="dangling">
                {t('containers.imageDangling')}
              </NativeSelectOption>
            </NativeSelect>
            {result.writable && (
              <>
                <Button
                  variant="outline"
                  disabled={pending}
                  onClick={() => setImageOp({ action: 'image.build' })}
                >
                  {t('containers.imageBuild')}
                </Button>
                <Button
                  variant="outline"
                  disabled={pending}
                  onClick={() => setImageOp({ action: 'image.load' })}
                >
                  {t('containers.imageLoad')}
                </Button>
              </>
            )}
          </>
        )}
        {pruneAction && (tab === 'images' ? result.writable && result.image_tools : canPrune) && (
          <Button
            variant="outline"
            disabled={pending || loading}
            onClick={() => setPrune(pruneAction)}
          >
            {taskAction(pruneAction, t)}
          </Button>
        )}
        {selectable && selected.length > 0 && (
          <ContainerBatchActions
            nodeName={node?.name}
            selected={selected}
            replace={
              result.container_tools?.batch_replace &&
              selected.some(
                (item) =>
                  !item.ComposeProject &&
                  ['running', 'created', 'exited'].includes(item.State ?? ''),
              )
                ? () => setBatchImages(selected)
                : undefined
            }
            pending={pending || loading}
            submit={submit}
            clear={clear}
          />
        )}
        <div className="ml-auto flex flex-wrap items-center gap-3 text-sm text-muted-foreground tabular-nums">
          {report?.received && (
            <time className="text-xs" dateTime={new Date(report.received * 1000).toISOString()}>
              {t('containers.sampleAt', { time: formatShortTime(report.received) })}
            </time>
          )}
          <span>
            {filtered.length} / {rows.length}
          </span>
        </div>
      </div>
      <DockerResourceTable
        tab={tab}
        visible={visible}
        clearFilter={search || filter ? () => changeFilter('', '') : undefined}
        actions={actions}
        onMenu={onMenu}
        sort={order}
        changeSort={changeSort}
        disabled={warning}
        active={active}
        selectedIds={selectedIds}
        checkItems={selectable ? checkItems : undefined}
        hidden={tab === 'containers' ? hidden : undefined}
        tools={{
          localBackups: !node && tab === 'volumes',
          samples: warning ? {} : report?.samples,
          updates: selectable && !imageChecks.busy ? updates : undefined,
          openUpdate: (row) =>
            imageChecks.last([row, ...checkRows.filter((item) => item.ID !== row.ID)]),
          openUsage: (target, name) => setDetail({ kind: 'stats', target, name }),
          openPorts: setPorts,
          openProject:
            tab === 'containers' && result.compose_services && result.writable
              ? setProject
              : undefined,
        }}
      />
      {filtered.length > 20 && <TablePagination {...pagination} />}
    </>
  );
}
