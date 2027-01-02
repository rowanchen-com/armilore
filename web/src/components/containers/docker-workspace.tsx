import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import {
  Package as Boxes,
  Cloud,
  Cube,
  Database,
  Files,
  GearSix,
  Stack as Layers3,
  ShareNetwork as Network,
  Plus,
  SquaresFour,
} from '@phosphor-icons/react';
import { RefreshButton } from '@/components/common/refresh-button';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useAuth } from '@/hooks/use-auth';
import { useI18n } from '@/hooks/use-i18n';
import { usePanelTab } from '@/hooks/use-panel-cache-state';
import type { AgentTarget } from '@/lib/agent-target';
import { formTitles } from '@/lib/docker/forms';
import { resources } from '@/lib/docker/resources';
import { ComposeTemplatesTab } from './compose-templates-tab';
import { DaemonConfigCard } from './daemon-config-card';
import { DockerOverviewTab } from './docker-overview-tab';
import { DockerResourcePanel } from './docker-resource-panel';
import { DockerSetup } from './docker-setup';
import { DockerTaskStatus } from './docker-task-status';
import { DockerWorkspaceDialogs } from './docker-workspace-dialogs';
import { RegistriesTab } from './registries-tab';
import { useContainerSamples } from './use-container-samples';
import { useContainerView } from './use-container-view';
import { useDockerDialogs } from './use-docker-dialogs';
import { useDockerInventory, useInventoryRefresh } from './use-docker-inventory';
import { useDockerRows } from './use-docker-rows';
import { useDockerTask } from './use-docker-task';
import { useVolumeSizes } from './use-volume-sizes';

const remoteTabs = ['overview', ...resources] as const;
const tabs = [...remoteTabs, 'registries', 'templates', 'settings'] as const;
type ContainerTab = (typeof tabs)[number];
const labels = {
  overview: 'nav.dashboard',
  containers: 'containers.containers',
  compose: 'containers.compose',
  images: 'containers.images',
  networks: 'containers.networks',
  volumes: 'containers.volumes',
  registries: 'dk.registryTab',
  templates: 'dk.templates',
  settings: 'containers.settings',
} as const;
const icons = {
  overview: SquaresFour,
  registries: Cloud,
  templates: Files,
  settings: GearSix,
  containers: Cube,
  images: Layers3,
  networks: Network,
  volumes: Database,
  compose: Boxes,
};

const createActions = {
  containers: 'container.create',
  images: 'image.pull',
  networks: 'network.create',
  volumes: 'volume.create',
  compose: 'compose.save',
} as const;

export function DockerWorkspace({
  initialProject = '',
  initialContainer = '',
  node,
  lock,
}: {
  initialProject?: string;
  initialContainer?: string;
  node?: AgentTarget;
  lock?: (busy: boolean) => void;
}) {
  const { t } = useI18n();
  const [params, setParams] = useSearchParams();
  const { isAdmin } = useAuth();
  const localAdmin = !node && isAdmin;
  const [remoteOverview, setRemoteOverview] = useState(false);
  const visibleTabs = localAdmin ? tabs : node && remoteOverview ? remoteTabs : resources;
  const currentTab = usePanelTab<ContainerTab>(
    node ? 'containers.node.' + node.id : 'containers',
    params.get('tab') ?? (initialProject ? 'compose' : null),
    visibleTabs,
    'containers',
  );
  const tab = resources.find((resource) => resource === currentTab);
  const [saving, setSaving] = useState(false);
  const [panelLoading, setPanelLoading] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const { loading, result, warning, read } = useDockerInventory(tab, refresh, node, 'page');
  // Only an inventory response from this node may advertise the overview.
  // Never send a cached local tab to an older or differently bound agent.
  if (node && result?.available && remoteOverview !== !!result.docker_overview) {
    setRemoteOverview(!!result.docker_overview);
  }
  const view = useContainerView();
  const volumeSizes = useVolumeSizes(tab === 'volumes' ? result?.volumes : undefined, node);
  const [actionMenu, setActionMenu] = useState(false);
  const list = useDockerRows(
    tab,
    tab === 'volumes' ? volumeSizes.items : tab && result?.[tab],
    view.hidden,
    tab === 'compose' ? initialProject : tab === 'containers' ? initialContainer : '',
    node?.id,
  );
  const { rows, visible, selected, clear, changeFilter, selectFailed, retainFailures } = list;
  const selectable = tab === 'containers' && !!result?.writable && !warning;

  function reload() {
    clear();
    setRefresh((n) => n + 1);
  }

  function switchTab(kind: ContainerTab, filter = '') {
    if (saving || kind === currentTab) return;
    const next = new URLSearchParams(params);
    next.set('tab', kind);
    if (kind !== 'compose') next.delete('compose');
    if (kind !== 'containers') next.delete('q');
    if (next.toString() !== params.toString()) setParams(next, { replace: true });
    setActionMenu(false);
    changeFilter(filter);
  }

  function refreshAfterTask(failed: string[]) {
    retainFailures(failed);
    setRefresh((n) => n + 1);
  }

  const tasks = useDockerTask(refreshAfterTask, node, result?.manage);
  const { task, setTask, submit, pending } = tasks;
  const dialogs = useDockerDialogs(tab, result, node, submit, reload);
  const { fileTarget, setDetail, setImageOp, setEditor, setPrune } = dialogs;

  useEffect(() => {
    lock?.(pending || !!fileTarget);
    return () => lock?.(false);
  }, [lock, pending, fileTarget]);

  const action = tab && createActions[tab];
  const showStats =
    tab === 'containers' && !!result?.batch_stats && !view.hidden.has('containers.stats');
  const {
    data: report,
    sampling,
    retry: retrySamples,
  } = useContainerSamples(visible, showStats && !loading && !warning ? result : undefined, node);
  const blocked =
    actionMenu || dialogs.open || loading || sampling || pending || selected.length > 0;
  useInventoryRefresh(
    tab === 'containers' && result?.available && !blocked ? view.seconds : 0,
    read,
  );

  const panel = { revision: refresh, pending: pending || saving, onLoadingChange: setPanelLoading };
  return (
    <>
      <Card>
        <CardHeader>
          <Tabs
            className="min-w-0 overflow-x-auto"
            value={currentTab}
            onValueChange={(v) => switchTab(v as ContainerTab)}
          >
            <TabsList>
              {visibleTabs.map((kind) => {
                const Icon = icons[kind];
                return (
                  <TabsTrigger key={kind} value={kind} disabled={saving && kind !== currentTab}>
                    <Icon />
                    {t(labels[kind])}
                  </TabsTrigger>
                );
              })}
            </TabsList>
          </Tabs>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            {node && <Badge variant="outline">{node.name}</Badge>}
            {result && (warning || !result.available) && (
              <Badge variant={warning ? 'warning' : 'destructive'}>
                {warning
                  ? t('containers.stale')
                  : result.requirements && !result.requirements.engine
                    ? t('containers.dockerUnavailable')
                    : tab === 'compose' && result.requirements && !result.requirements.compose
                      ? t('dk.composeUnavailable')
                      : t('dk.inventoryFailed')}
              </Badge>
            )}
            <RefreshButton
              compact
              loading={tab ? loading : panelLoading}
              disabled={saving}
              onClick={reload}
            />
            {action && (!node || result?.writable) && (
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
          {currentTab === 'overview' ? (
            <DockerOverviewTab
              {...panel}
              node={node}
              onFilter={switchTab}
              onPrune={setPrune}
              onRetry={reload}
            />
          ) : currentTab === 'registries' ? (
            <RegistriesTab {...panel} onSavingChange={setSaving} />
          ) : currentTab === 'templates' ? (
            <ComposeTemplatesTab
              {...panel}
              onSavingChange={setSaving}
              onSelect={({ id, name, content }) => {
                switchTab('compose');
                // Template names can be free-form. Project names have a stricter Docker syntax.
                const value = /^[a-z0-9][a-z0-9_-]{0,99}$/.test(name) ? name : '';
                setEditor({ action: 'compose.save', value, yaml: content, templateId: id });
              }}
            />
          ) : currentTab === 'settings' ? (
            <div className="space-y-5 border-t p-card">
              <DaemonConfigCard {...panel} onSavingChange={setSaving} onSaved={reload} />
            </div>
          ) : !tab || !result ? (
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
            <DockerResourcePanel
              tab={tab}
              node={node}
              result={result}
              loading={loading}
              warning={!!warning}
              list={list}
              selectable={selectable}
              view={view}
              showStats={showStats}
              report={report}
              volumeSizes={volumeSizes}
              tasks={tasks}
              dialogs={dialogs}
              onMenu={setActionMenu}
            />
          )}
        </CardContent>
      </Card>
      <DockerWorkspaceDialogs
        tab={tab}
        node={node}
        result={result}
        warning={!!warning}
        rows={rows}
        tasks={tasks}
        dialogs={dialogs}
        switchTab={switchTab}
      />
    </>
  );
}
