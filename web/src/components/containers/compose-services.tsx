import { useCallback, useState } from 'react';
import { ComposeRollout, type ServiceAction, type ServiceRecovery } from './compose-rollout';
import { CaretRight, WarningCircle } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import { DialogPresence, Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { useConfirm } from '@/hooks/use-confirm';
import { useI18n } from '@/hooks/use-i18n';
import { usePanelCacheState } from '@/hooks/use-panel-cache-state';
import { RefreshButton } from '@/components/common/refresh-button';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import type { AgentTarget } from '@/lib/agent-target';
import { detailPath, type Detail, dockerDetail } from '@/lib/docker/api';
import { containerProblem, resourceStatus } from '@/lib/docker/resources';
import { taskAction } from '@/lib/tasks/actions';
import { ComposeReplica, type Replica } from './compose-replica';
import { DockerTaskStatus } from './docker-task-status';
import type { DockerOperationProps, DockerTask } from './use-docker-task';

const verbs = ['start', 'restart', 'stop'] as const;
type Verb = (typeof verbs)[number];
type Service = { name: string; replicas: Replica[]; actions: Partial<Record<Verb, string[]>> };
type Response = {
  managed: boolean;
  services: Service[];
  rollout?: boolean;
  recovery?: ServiceRecovery | null;
};
const row = (r: Replica) => ({ State: r.state, Status: r.status });
const problem = (r: Replica) => containerProblem(row(r));

interface Props {
  node?: AgentTarget;
  project: string;
  managed: boolean;
  paused: boolean;
  busy: boolean;
  task?: DockerTask;
  dismissTask: () => void;
  submit: DockerOperationProps['submit'];
  focus?: string;
  edit: () => void;
  view: (detail: Detail) => void;
  commit?: (id: string) => void;
  terminal?: (target: { target: string; name: string }) => void;
  close: () => void;
}

export function ComposeServices({
  node,
  project,
  managed,
  paused,
  busy,
  task,
  dismissTask,
  submit,
  focus,
  edit,
  view,
  commit,
  terminal,
  close,
}: Props) {
  const { t } = useI18n();
  const confirm = useConfirm();
  const [data, setData] = useState<Response>();
  const [query, setQuery] = useState(focus ?? '');
  const [operation, selectOperation] = useState<ServiceAction | undefined>(() =>
    focus ? { action: 'compose.rollout', service: focus } : undefined,
  );
  const [issues, setIssues] = useState(false);
  const [live, setLive] = usePanelCacheState('refresh', 'containers.composeServices', true);
  const [expanded, setExpanded] = useState<string[]>([]);
  const read = useCallback(
    async (get: PollFetcher, signal: AbortSignal) => {
      const next = node
        ? await dockerDetail<Response>('compose_services', project, node, signal)
        : await get<Response>(detailPath('compose_services', project));
      if (!signal.aborted) setData(next);
    },
    [project, node],
  );
  const active = managed && data?.managed;
  const record = data?.recovery;
  const showOperation =
    operation &&
    (operation.action === 'compose.rollout'
      ? active && data?.rollout && !record
      : record &&
        operation.record.revision === record.revision &&
        (operation.action === 'compose.dismiss' || active));
  const { loading, loadError, refresh } = usePolling(read, {
    pollMs: live ? 5000 : 0,
    paused: paused || busy || !!showOperation,
  });
  const search = query.trim().toLowerCase();
  const groups = data?.services || [];
  const problems = groups.reduce((count, s) => count + s.replicas.filter(problem).length, 0);
  const serviceTask =
    task &&
    (task.action.startsWith('compose.service.') ||
      ['compose.rollout', 'compose.recover', 'compose.dismiss'].includes(task.action)) &&
    task.target.startsWith(project + ' / ');
  const visible = groups.flatMap((service) => {
    const matches = service.replicas.filter(
      (r) =>
        (!issues || problem(r)) &&
        (!search ||
          [service.name, r.name, r.id, r.image, r.ports, r.status, resourceStatus(row(r), t)]
            .join(' ')
            .toLowerCase()
            .includes(search)),
    );
    return matches.length ? [{ service, matches }] : [];
  });
  async function operate(service: Service, verb: Verb, targets: string[], single = false) {
    const action = 'compose.service.' + verb;
    const label = taskAction(single ? verb : action, t);
    const names = service.replicas.filter((r) => targets.includes(r.id)).map((r) => r.name);
    const scope = names.join(', ');
    if (
      !(await confirm({
        title: [node?.name, project, service.name, label].filter(Boolean).join(' · '),
        description: t('containers.replicaScope', { count: targets.length }) + '\n' + scope,
        confirmText: label,
        destructive: verb !== 'start',
      }))
    )
      return;
    await submit({
      action,
      target: project,
      value: service.name,
      replica_only: single,
      confirm: single ? targets[0] : service.name,
      targets,
    });
    refresh();
  }
  const rolloutView = operation && showOperation && (
    <ComposeRollout
      project={project}
      operation={operation}
      edit={edit}
      close={() => selectOperation(undefined)}
      submit={submit}
      node={node}
      pending={busy}
      refresh={refresh}
    />
  );
  const servicesView = !rolloutView && (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent
        drawer
        allowOutsideInteraction={!busy}
        scrollable={false}
        className="max-w-5xl"
        aria-describedby={undefined}
      >
        <DialogHeader className="flex-row flex-wrap items-center gap-2">
          <DialogTitle className="min-w-0 flex-1 truncate" title={project}>
            {[node?.name, project, t('containers.services')].filter(Boolean).join(' · ')}
          </DialogTitle>
          {data && !active && (
            <span className="text-xs text-muted-foreground">{t('containers.external')}</span>
          )}
          <label className="flex cursor-pointer items-center gap-2 text-sm">
            <Switch checked={live} onCheckedChange={setLive} />
            {t('containers.live')}
          </label>
          <RefreshButton loading={loading} onClick={refresh} />
        </DialogHeader>
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden px-5 py-4 sm:px-6">
        <div className="flex flex-wrap items-center gap-2">
          <Input
            className="min-w-40 flex-1"
            type="search"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setExpanded([]);
            }}
            aria-label={t('containers.serviceFilter')}
            placeholder={t('containers.serviceFilter')}
          />
          <Button
            size="sm"
            variant={issues ? 'secondary' : 'outline'}
            aria-pressed={issues}
            onClick={() => {
              setIssues(!issues);
              setExpanded([]);
            }}
          >
            <WarningCircle className={problems ? 'text-destructive' : ''} />
            {t('containers.problems')} {problems}
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => view({ kind: 'compose_logs', target: project, name: project })}
          >
            {t('containers.projectLogs')}
          </Button>
        </div>
        {record && (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-500/50 bg-amber-500/5 p-3 text-sm">
            <span className="mr-auto break-all">
              {t('containers.pendingService')} · <strong>{record.service}</strong>
            </span>
            <Button
              size="sm"
              variant="outline"
              disabled={busy || !!loadError || loading}
              onClick={() =>
                selectOperation({ action: 'compose.dismiss', service: record.service, record })
              }
            >
              {t('containers.dismissRecovery')}
            </Button>
            {active && (
              <Button
                size="sm"
                disabled={busy || !!loadError || loading}
                onClick={() =>
                  selectOperation({ action: 'compose.recover', service: record.service, record })
                }
              >
                {t('containers.recoverService')}
              </Button>
            )}
          </div>
        )}
        {serviceTask && (
          <DockerTaskStatus
            key={task.id}
            task={task}
            rows={groups.flatMap((group) =>
              group.replicas.map((r) => ({ ID: r.id, Names: r.name })),
            )}
            nodeName={node?.name}
            dismiss={dismissTask}
          />
        )}
        {loadError && (
          <p role="alert" className="max-h-24 overflow-auto text-sm break-all text-destructive">
            {loadError}
          </p>
        )}
        <div className="min-h-0 overflow-y-auto rounded-md border text-sm">
          {visible.map(({ service, matches }) => {
            const replicas = service.replicas;
            const full = matches.length === replicas.length || expanded.includes(service.name);
            return (
              <section key={service.name} className="border-b last:border-b-0">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 bg-muted/60 px-3 py-2">
                  <h3 className="min-w-0 truncate font-semibold" title={service.name}>
                    {service.name || t('containers.noServiceLabel')}
                  </h3>
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {t('containers.replicaCount', {
                      running: replicas.filter((r) => r.state === 'running').length,
                      total: replicas.length,
                    })}
                  </span>
                  <div className="ml-auto flex flex-wrap gap-1">
                    {active && data?.rollout && !record && full && service.name && (
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={
                          busy ||
                          loading ||
                          !!loadError ||
                          replicas.length > 100 ||
                          replicas.some((r) => r.oneoff)
                        }
                        onClick={() =>
                          selectOperation({ action: 'compose.rollout', service: service.name })
                        }
                      >
                        {t('containers.checkImages')}
                      </Button>
                    )}
                    {service.name && (
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() =>
                          view({
                            kind: 'compose_logs',
                            target: project,
                            name: project,
                            service: service.name,
                          })
                        }
                      >
                        {t('containers.serviceLogs')}
                      </Button>
                    )}
                    {!full ? (
                      <Button
                        variant="link"
                        size="xs"
                        onClick={() => setExpanded((prev) => [...prev, service.name])}
                      >
                        {t('containers.showService')}
                        <CaretRight />
                      </Button>
                    ) : (
                      active &&
                      !record &&
                      verbs.map((verb) => {
                        const ids = service.actions[verb];
                        if (!ids?.length) return null;
                        return (
                          <Button
                            key={verb}
                            size="xs"
                            variant="outline"
                            disabled={busy || loading || !!loadError || ids.length > 100}
                            title={
                              ids.length > 100
                                ? t('containers.batchLimit')
                                : taskAction('compose.service.' + verb, t)
                            }
                            onClick={() => void operate(service, verb, ids)}
                          >
                            {taskAction(verb, t)} · {ids.length}
                          </Button>
                        );
                      })
                    )}
                  </div>
                </div>
                <div className="divide-y">
                  {(full ? replicas : matches).map((r) => (
                    <ComposeReplica
                      key={r.id}
                      project={project}
                      replica={r}
                      view={view}
                      nodeName={node?.name}
                      terminal={active ? terminal : undefined}
                      commit={active ? commit : undefined}
                      disabled={busy || loading || !!loadError}
                      actions={
                        active && !record && replicas.length > 1
                          ? verbs
                              .filter((verb) => service.actions[verb]?.includes(r.id))
                              .map((verb) => ({
                                label: taskAction(verb, t),
                                run: () => void operate(service, verb, [r.id], true),
                              }))
                          : []
                      }
                    />
                  ))}
                </div>
              </section>
            );
          })}
          {!visible.length && !loadError && (
            <p role="status" className="py-10 text-center text-muted-foreground">
              {t(
                !data
                  ? 'common.loading'
                  : groups.length
                    ? 'containers.noServiceMatch'
                    : 'containers.noReplicas',
              )}
            </p>
          )}
        </div>
        </div>
      </DialogContent>
    </Dialog>
  );
  return (
    <>
      <DialogPresence>{servicesView}</DialogPresence>
      <DialogPresence>{rolloutView}</DialogPresence>
    </>
  );
}
