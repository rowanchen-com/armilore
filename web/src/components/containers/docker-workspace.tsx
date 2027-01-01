import { usePanelTab } from '@/hooks/use-panel-cache-state';
import { useSearchParams } from 'react-router';
import {
  DialogPresence,
  Dialog,
  DialogContent,
  DialogTitle,
  DialogHeader,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import { Spinner } from '@/components/ui/spinner';
import { BatchImageDialog } from './batch-image-dialog';
import { ImageCheckDialog } from './image-check-dialog';
import { useImageChecks } from './use-image-checks';
import { available } from '@/lib/docker/image-check';
import { StatusBadge } from '@/components/common/status-badge';
import { ContainerReplacement } from './container-replacement';
import { ReplacementReview } from './replacement-review';
import { ContainerCommit } from './container-commit';
import { ImageDialog } from './image-dialog';
import { DockerPruneDialog } from './docker-prune-dialog';
import { taskAction } from '@/lib/tasks/actions';
import { formTitles } from '@/lib/docker/forms';
import {
  pruneActions,
  type PruneAction,
  type DockerRow,
  resources,
  type DockerResource as Resource,
} from '@/lib/docker/resources';
import { DockerResourceTable } from './docker-resource-table';
import { useVolumeSizes } from './use-volume-sizes';
import { useDockerRows } from './use-docker-rows';
import { ContainerListControls } from './container-list-controls';
import { useContainerView } from './use-container-view';
import { ContainerPortsDialog } from './container-ports';
import { useContainerSamples } from './use-container-samples';
import { TablePagination } from '@/components/common/table-pagination';
import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { useDockerActions } from './use-docker-actions';
import {
  Package as Boxes,
  CaretDown,
  Cloud,
  Database,
  GearSix,
  Stack as Layers3,
  ShareNetwork as Network,
  Plus,
} from '@phosphor-icons/react';
import { RefreshButton } from '@/components/common/refresh-button';
import { SearchField } from '@/components/common/search-field';
import { DockerIcon as Container } from '@/components/containers/docker-icon';
import { RegistryDialog } from '@/components/containers/registry-dialog';
import { DockerOverview } from '@/components/containers/docker-overview';
import { ComposeServices } from './compose-services';
import { VolumeSnapshots } from './volume-snapshots';
import { VolumeSwitch } from './volume-switch';
import { ComposeArchives } from './compose-archives';
import { ComposeTemplatesDialog } from '@/components/containers/compose-templates-dialog';
import { ContainerExecDialog } from '@/components/containers/container-exec-dialog';
import { DaemonConfigDialog } from '@/components/containers/daemon-config-dialog';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { DockerSetup } from './docker-setup';
import { useI18n } from '@/hooks/use-i18n';
import { formatShortTime, formatTimestamp } from '@/lib/format';
import { useDockerInventory, useInventoryRefresh } from './use-docker-inventory';
import type { AgentTarget } from '@/lib/agent-target';
import { DockerTaskStatus } from './docker-task-status';
import { ContainerBatchActions } from './container-batch';
import { DockerDetail } from './docker-detail';
import { DockerEditor } from './docker-editor';
import { useDockerTask } from './use-docker-task';

const ContainerFiles = lazy(() =>
  import('./container-files').then((module) => ({ default: module.ContainerFiles })),
);
const ComposeEditor = lazy(() => import('./compose-editor'));
const icons = {
  containers: Container,
  images: Layers3,
  networks: Network,
  volumes: Database,
  compose: Boxes,
};
const searchLabels = {
  containers: 'containers.serviceFilter',
  images: 'containers.imageFilter',
  networks: 'containers.networkFilter',
  volumes: 'containers.volumeFilter',
  compose: 'containers.composeFilter',
} as const;

const createActions = {
  containers: 'container.create',
  images: 'image.pull',
  networks: 'network.create',
  volumes: 'volume.create',
  compose: 'compose.save',
} as const;

export function DockerWorkspace({
  initialProject = '',
  node,
  lock,
}: {
  initialProject?: string;
  node?: AgentTarget;
  lock?: (busy: boolean) => void;
}) {
  const { t } = useI18n();
  const [params, setParams] = useSearchParams();
  const tab = usePanelTab<Resource>(
    'containers',
    params.get('tab') ?? (initialProject ? 'compose' : null),
    resources,
    'containers',
  );
  const [refresh, setRefresh] = useState(0);
  const { loading, result, counts, warning, showOverview, read } = useDockerInventory(
    tab,
    refresh,
    node,
    'page',
  );
  const view = useContainerView();
  const volumeSizes = useVolumeSizes(tab === 'volumes' ? result?.volumes : undefined, node);
  const [ports, setPorts] = useState<DockerRow>();
  const imageChecks = useImageChecks(
    !node && tab === 'containers' && !!result?.writable && !!result.container_tools?.image_check,
  );
  const lastCheck = imageChecks.task;
  const [batchImages, setBatchImages] = useState<DockerRow[]>();
  const [actionMenu, setActionMenu] = useState(false);
  const [prune, setPrune] = useState<PruneAction>();
  const [registries, setRegistries] = useState(false);
  const [daemonOpen, setDaemonOpen] = useState(false);
  const [archivesOpen, setArchivesOpen] = useState(false);
  const [snapshotsOpen, setSnapshotsOpen] = useState(false);
  const [templatesOpen, setTemplatesOpen] = useState(false);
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
    selectFailed,
    clear,
    retainFailures,
    pagination,
  } = useDockerRows(
    tab,
    tab === 'volumes' ? volumeSizes.items : result?.[tab],
    view.hidden,
    tab === 'compose' ? initialProject : '',
  );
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
  const canPrune = !warning && !!result?.writable && (!node || !!result.scoped_prune);
  const pruneAction = tab === 'compose' ? undefined : pruneActions[tab];
  const selectable = tab === 'containers' && !!result?.writable && !warning;
  function reload() {
    clear();
    setRefresh((n) => n + 1);
  }
  function switchResource(kind: Resource, state = '') {
    const next = new URLSearchParams(params);
    next.set('tab', kind);
    if (kind !== 'compose') next.delete('compose');
    if (next.toString() !== params.toString()) setParams(next, { replace: true });
    setActionMenu(false);
    changeFilter(state, kind === tab ? '' : query);
  }
  function refreshAfterTask(failed: string[]) {
    retainFailures(failed);
    setRefresh((n) => n + 1);
  }
  const { task, setTask, submit, pending, active } = useDockerTask(
    refreshAfterTask,
    node,
    result?.manage,
  );

  const {
    actions,
    removing,
    setRemoving,
    volumeSwitch,
    setVolumeSwitch,
    commit,
    setCommit,
    replacement,
    setReplacement,
    imageOp,
    setImageOp,
    editor,
    setEditor,
    detail,
    setDetail,
    execTarget,
    setExecTarget,
    fileTarget,
    setFileTarget,
    project,
    setProject: openProject,
  } = useDockerActions(tab, result, node, submit, reload, setPorts);
  const [force, setForce] = useState(false);
  function closeRemove() {
    setRemoving(undefined);
    setForce(false);
  }
  const [serviceFocus, setServiceFocus] = useState<string>();
  function setProject(name?: string, service?: string) {
    setServiceFocus(service);
    openProject(name);
  }
  useEffect(() => {
    lock?.(pending || !!fileTarget);
    return () => lock?.(false);
  }, [lock, pending, fileTarget]);
  const action = createActions[tab];
  const showStats =
    tab === 'containers' && !!result?.batch_stats && !view.hidden.has('containers.stats');
  const {
    data: report,
    sampling,
    retry: retrySamples,
  } = useContainerSamples(visible, showStats && !loading && !warning ? result : undefined, node);
  const blocked = !!(
    actionMenu ||
    removing ||
    loading ||
    sampling ||
    pending ||
    selected.length ||
    editor ||
    commit ||
    replacement ||
    batchImages ||
    imageChecks.dialog ||
    detail ||
    imageOp ||
    project ||
    ports ||
    execTarget ||
    fileTarget ||
    daemonOpen ||
    registries ||
    archivesOpen ||
    snapshotsOpen ||
    volumeSwitch ||
    templatesOpen ||
    prune
  );
  useInventoryRefresh(
    tab === 'containers' && result?.available && !blocked ? view.seconds : 0,
    read,
  );
  const hidden = new Set(view.hidden);
  if (!showStats) hidden.add('containers.stats');
  const metric = tab === 'containers' ? filter : tab === 'images' && !filter ? 'images' : undefined;
  return (
    <div className="space-y-grid">
      {showOverview && (
        <DockerOverview
          revision={refresh}
          node={node}
          counts={counts}
          active={search || loading ? undefined : metric}
          onFilter={switchResource}
          onPrune={canPrune ? setPrune : undefined}
          pending={pending || loading}
        />
      )}
      <Card>
        <CardHeader className="flex-wrap">
          <Tabs
            className="min-w-0 overflow-x-auto"
            value={tab}
            onValueChange={(v) => switchResource(v as Resource)}
          >
            <TabsList>
              {resources.map((kind) => {
                const Icon = icons[kind];
                return (
                  <TabsTrigger key={kind} value={kind}>
                    <Icon />
                    {t(`containers.${kind}`)}
                  </TabsTrigger>
                );
              })}
            </TabsList>
          </Tabs>
          <div className="flex flex-wrap items-center gap-2">
            {node && <Badge variant="outline">{node.name}</Badge>}
            {result && (
              <Badge variant={warning ? 'warning' : result.available ? 'success' : 'secondary'}>
                {warning
                  ? t('containers.stale')
                  : result.available
                    ? t('containers.dockerReady')
                    : result.requirements && !result.requirements.engine
                      ? t('containers.dockerUnavailable')
                      : tab === 'compose' && result.requirements && !result.requirements.compose
                        ? t('dk.composeUnavailable')
                        : t('dk.inventoryFailed')}
              </Badge>
            )}
            {!node && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="sm">
                    <GearSix className="size-4" />
                    {t('dk.daemonConfig')}
                    <CaretDown weight="bold" className="size-3 text-muted-foreground" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem
                    disabled={!result?.writable || pending}
                    onSelect={() => setRegistries(true)}
                  >
                    <Cloud />
                    {t('dk.registry')}
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => setTemplatesOpen(true)}>
                    <Boxes />
                    {t('dk.templates')}
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => setDaemonOpen(true)}>
                    <GearSix />
                    {t('dk.daemonConfig')}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
            <RefreshButton compact loading={loading} onClick={reload} />
            {(!node || result?.writable) && (
              <Button
                disabled={!result?.writable || !!warning || loading || pending}
                onClick={() => setEditor({ action })}
              >
                <Plus weight="bold" />
                {t(formTitles[action])}
              </Button>
            )}
          </div>
        </CardHeader>
        <CardContent className="docker-resources p-0">
          {(warning || report?.error) && (
            <div
              role="alert"
              className="flex flex-wrap items-center gap-3 border-b bg-muted/30 px-card py-2 text-sm"
            >
              <span className="min-w-0 flex-1 break-words">
                {t(warning ? 'containers.inventoryStale' : 'containers.usageUnavailable')}{' '}
                {warning || report?.error}
              </span>
              <Button
                size="sm"
                variant="outline"
                onClick={warning ? reload : retrySamples}
                disabled={pending || loading || sampling}
              >
                {t('containers.retry')}
              </Button>
            </div>
          )}
          {task && (
            <DockerTaskStatus
              key={task.id}
              task={task}
              nodeName={node?.name}
              rows={tab === 'containers' ? rows : []}
              inspectImage={(target, name) => setDetail({ kind: 'image', target, name })}
              saveImage={
                !pending && !loading && result?.writable
                  ? (target, revision) => setImageOp({ action: 'image.save', target, revision })
                  : undefined
              }
              tagImage={
                !pending && !loading && result?.writable
                  ? (target) => setEditor({ action: 'image.tag', target })
                  : undefined
              }
              select={selectable && !pending && !loading ? selectFailed : undefined}
              dismiss={() => setTask(undefined)}
            />
          )}
          {!result ? (
            <p className="p-10 text-center text-sm text-muted-foreground">{t('common.loading')}</p>
          ) : !result.available ? (
            <DockerSetup
              requirements={result.requirements}
              needsCompose={tab === 'compose'}
              error={result.error}
              pending={pending || loading}
              retry={reload}
              submit={node ? undefined : submit}
            />
          ) : (
            <>
              {tab === 'containers' && !!result.replacements?.length && (
                <ReplacementReview
                  tickets={result.replacements}
                  batch={!!result.container_tools?.batch_replace}
                  containers={result.containers ?? []}
                  node={node}
                  submit={submit}
                  pending={!result.writable || pending || loading || !!warning}
                />
              )}
              {node && !result.manage && tab !== 'compose' && (
                <p className="px-card text-xs text-muted-foreground">
                  {t('containers.nodeUpgrade')}
                </p>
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
                {tab === 'volumes' && result.writable && result.volume_snapshots && (
                  <Button
                    variant="outline"
                    disabled={pending}
                    onClick={() => setSnapshotsOpen(true)}
                  >
                    {t('containers.volumeSnapshots')}
                  </Button>
                )}
                {tab === 'compose' && result.writable && result.compose_history && (
                  <Button
                    variant="outline"
                    disabled={pending}
                    onClick={() => setArchivesOpen(true)}
                  >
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
                      onClick={() =>
                        imageChecks.start(targets, !selected.length && !search && !filter)
                      }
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
                            {lastCheck.status !== 'success' && (
                              <StatusBadge status={lastCheck.status} />
                            )}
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
                      <NativeSelectOption value="used">
                        {t('containers.imageUsed')}
                      </NativeSelectOption>
                      <NativeSelectOption value="unused">
                        {t('containers.imageUnused')}
                      </NativeSelectOption>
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
                      <NativeSelectOption value="used">
                        {t('containers.imageUsed')}
                      </NativeSelectOption>
                      <NativeSelectOption value="unused">
                        {t('containers.imageUnused')}
                      </NativeSelectOption>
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
                {pruneAction &&
                  (tab === 'images' ? result.writable && result.image_tools : canPrune) && (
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
                    <time
                      className="text-xs"
                      dateTime={new Date(report.received * 1000).toISOString()}
                    >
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
                onMenu={setActionMenu}
                sort={order}
                changeSort={changeSort}
                disabled={!!warning}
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
          )}
        </CardContent>
      </Card>
      <DialogPresence>
        {volumeSwitch && (
          <VolumeSwitch
            key={[node?.id, node?.binding, volumeSwitch.source].join(':')}
            choice={volumeSwitch}
            node={node}
            pending={pending}
            submit={submit}
            close={() => setVolumeSwitch(undefined)}
            onQueued={() => {
              setVolumeSwitch(undefined);
              switchResource('containers');
            }}
          />
        )}
      </DialogPresence>
      <DialogPresence>
        {snapshotsOpen && (
          <VolumeSnapshots
            key={[node?.id, node?.binding].join(':')}
            node={node}
            pending={pending}
            submit={submit}
            onRestored={result?.volume_switch ? setVolumeSwitch : undefined}
            volumes={rows}
            close={() => setSnapshotsOpen(false)}
          />
        )}
      </DialogPresence>
      <DialogPresence>
        {removing && (
          <Dialog
            open
            onOpenChange={(open) => {
              if (!open) closeRemove();
            }}
          >
            <DialogContent className="sm:max-w-md">
              <DialogHeader>
                <DialogTitle className="break-all">
                  {t('common.delete')} · {node && node.name + ' / '}
                  {removing.name}
                </DialogTitle>
                <DialogDescription>{t('containers.removeWarning')}</DialogDescription>
              </DialogHeader>
              {removing.running && (
                <label className="flex cursor-pointer items-start gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="mt-0.5 size-4 accent-destructive"
                    checked={force}
                    onChange={(e) => setForce(e.target.checked)}
                  />
                  <span>
                    {t('containers.forceRemove')}
                    <span className="block text-xs text-muted-foreground">
                      {t('containers.killHint')}
                    </span>
                  </span>
                </label>
              )}
              <DialogFooter>
                <Button variant="outline" onClick={closeRemove}>
                  {t('common.cancel')}
                </Button>
                <Button
                  variant="destructive"
                  disabled={(removing.running && !force) || active?.ids.has(removing.target)}
                  onClick={() => {
                    void submit({
                      action: 'container.remove',
                      target: removing.target,
                      confirm: removing.target,
                      ...(force ? { force: true } : {}),
                    });
                    closeRemove();
                  }}
                >
                  {t('common.delete')}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        )}
      </DialogPresence>
      <DialogPresence>
        {ports && (
          <ContainerPortsDialog
            row={ports}
            local={!node && !!result?.writable && !warning}
            close={() => setPorts(undefined)}
          />
        )}
      </DialogPresence>
      <DialogPresence>
        {fileTarget && (
          <Suspense
            fallback={
              <Dialog
                open
                onOpenChange={(open) => {
                  if (!open) setFileTarget(undefined);
                }}
              >
                <DialogContent className="max-w-sm">
                  <DialogTitle>{t('containers.files')}</DialogTitle>
                  <div className="flex items-center gap-2 text-sm" role="status">
                    <Spinner />
                    {t('common.loading')}
                  </div>
                </DialogContent>
              </Dialog>
            }
          >
            <ContainerFiles
              key={[node?.id, node?.binding, fileTarget.target].join(':')}
              {...fileTarget}
              node={node}
              close={() => setFileTarget(undefined)}
            />
          </Suspense>
        )}
      </DialogPresence>
      <DialogPresence>
        {imageChecks.dialog && (
          <ImageCheckDialog
            key={imageChecks.host?.task?.id ?? 0}
            host={imageChecks.host}
            rows={imageChecks.dialog.rows}
            node={node}
            submit={submit}
            pending={pending || !!warning}
            compose={result?.compose_services ? setProject : undefined}
            close={imageChecks.close}
          />
        )}
      </DialogPresence>
      <DialogPresence>
        {batchImages && (
          <BatchImageDialog
            selected={batchImages}
            node={node}
            submit={submit}
            pending={pending}
            close={() => setBatchImages(undefined)}
          />
        )}
      </DialogPresence>
      <DialogPresence>
        {replacement && (
          <ContainerReplacement
            key={replacement.id}
            target={replacement.id}
            edit={replacement.edit}
            tools={result?.container_tools}
            task={task}
            node={node}
            submit={submit}
            close={() => setReplacement(undefined)}
            pending={pending}
          />
        )}
      </DialogPresence>
      <DialogPresence>
        {commit && (
          <ContainerCommit
            key={commit}
            target={commit}
            backup={result?.image_tools?.backup}
            queued={() => setProject(undefined)}
            node={node}
            pending={pending}
            submit={submit}
            close={() => setCommit(undefined)}
          />
        )}
      </DialogPresence>
      <DialogPresence>
        {imageOp && (
          <ImageDialog
            operation={imageOp}
            node={node}
            submit={submit}
            pending={pending}
            close={() => setImageOp(undefined)}
            paths={result?.image_tools}
          />
        )}
      </DialogPresence>
      <DialogPresence>
        {prune && (
          <DockerPruneDialog
            key={prune}
            action={prune}
            node={node}
            submit={submit}
            pending={pending}
            close={() => setPrune(undefined)}
          />
        )}
      </DialogPresence>
      <DialogPresence>
        {archivesOpen && (
          <ComposeArchives
            node={node}
            select={(target) => {
              setArchivesOpen(false);
              setEditor({ action: 'compose.save', target, archived: true });
            }}
            close={() => setArchivesOpen(false)}
          />
        )}
      </DialogPresence>
      <DialogPresence>
        {editor?.action === 'compose.save' ? (
          <Suspense fallback={<p role="status">{t('common.loading')}</p>}>
            <ComposeEditor
              key={node?.binding}
              canApply={!!result?.compose_history}
              task={task}
              node={node}
              editor={editor}
              submit={submit}
              close={() => setEditor(undefined)}
              busy={pending}
            />
          </Suspense>
        ) : (
          editor &&
          result?.writable && (
            <DockerEditor
              task={task}
              node={node}
              tools={result.container_tools}
              interfaces={result.interfaces}
              editor={editor}
              submit={submit}
              close={() => setEditor(undefined)}
              busy={pending}
            />
          )
        )}
      </DialogPresence>
      <DialogPresence>
        {project && (
          <ComposeServices
            key={project}
            project={project}
            focus={serviceFocus}
            edit={() => {
              setProject(undefined);
              switchResource('compose');
              setEditor({ action: 'compose.save', target: project });
            }}
            node={node}
            managed={
              !!result?.writable &&
              (tab === 'containers' || !!rows.find((row) => row.Name === project)?.Managed)
            }
            commit={result?.writable && result.image_tools?.commit ? setCommit : undefined}
            paused={!!detail || !!execTarget || !!commit}
            busy={pending}
            task={task}
            dismissTask={() => setTask(undefined)}
            submit={submit}
            view={setDetail}
            terminal={!node || result?.terminal ? setExecTarget : undefined}
            close={() => setProject(undefined)}
          />
        )}
      </DialogPresence>
      <DialogPresence>
        {detail && (
          <DockerDetail
            logTools={result?.log_tools}
            key={[node?.binding, detail.kind, detail.target, detail.service, detail.member].join(':')}
            node={node}
            detail={detail}
            close={() => setDetail(undefined)}
          />
        )}
      </DialogPresence>
      <DialogPresence>
        {execTarget && (!node || result?.terminal) && (
          <ContainerExecDialog
            node={node}
            target={execTarget.target}
            name={execTarget.name}
            onClose={() => setExecTarget(null)}
          />
        )}
      </DialogPresence>
      {!node && (
        <>
          <DialogPresence>
            {registries && (
              <RegistryDialog
                close={() => setRegistries(false)}
                pull={(prefix) => {
                  setRegistries(false);
                  setEditor({ action: 'image.pull', value: prefix });
                }}
              />
            )}
          </DialogPresence>
          <DialogPresence>
            {daemonOpen && (
              <DaemonConfigDialog
                onClose={() => setDaemonOpen(false)}
                onSaved={() => {
                  setDaemonOpen(false);
                  reload();
                }}
                pending={pending}
                onPrune={setPrune}
              />
            )}
          </DialogPresence>
          <ComposeTemplatesDialog
            open={templatesOpen}
            writable={Boolean(result?.writable) && !pending}
            onClose={() => setTemplatesOpen(false)}
            onSelect={(name, yaml) => {
              setTemplatesOpen(false);
              switchResource('compose');
              setEditor({ action: 'compose.save', value: name, yaml });
            }}
          />
        </>
      )}
    </div>
  );
}
