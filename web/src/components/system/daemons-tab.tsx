import { lazy, Suspense, useCallback, useState } from 'react';
import {
  ArrowsClockwise,
  ArrowSquareOut,
  DotsThree,
  GitBranch,
  PencilSimple,
  Play,
  Plus,
  Stop,
  Trash,
} from '@phosphor-icons/react';
import { Link } from 'react-router';
import { toast } from 'sonner';

import { DialogPresence } from '@/components/ui/dialog';
import { AsyncButton } from '@/components/common/async-button';
import { SearchField } from '@/components/common/search-field';
import { TablePagination } from '@/components/common/table-pagination';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useConfirm } from '@/hooks/use-confirm';
import { useTablePage } from '@/hooks/use-table-page';
import { DaemonEditor } from './daemons/editor';
import { ProjectEndpoint } from './daemons/endpoint';
import { hostLogLink } from '@/lib/log-utils';
import { ProjectPublish, type Publication } from './daemons/publish';
import { daemonPath, type DaemonItem } from '@/lib/daemon-types';
import { serviceRuntime, type ServiceRuntime } from '@/lib/service-runtimes';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { RefreshButton } from '@/components/common/refresh-button';

const TaskLogDialog = lazy(async () => ({
  default: (await import('@/components/tasks/task-log-dialog')).TaskLogDialog,
}));

export function DaemonsTab({
  projects = false,
  focus,
  runtime,
}: { projects?: boolean; focus?: string | null; runtime?: ServiceRuntime } = {}) {
  const { t } = useI18n();
  const confirm = useConfirm();
  const [items, setItems] = useState<DaemonItem[]>([]);
  const [editor, setEditor] = useState<{
    editing?: DaemonItem;
    base?: DaemonItem;
    createProject?: boolean;
  }>();
  const [publishing, setPublishing] = useState<Publication>();
  const [pending, setPending] = useState('');
  const [releaseTask, setReleaseTask] = useState<number>();
  const [search, setSearch] = useState('');
  const query = search.trim().toLowerCase();
  const visible = items.filter((item) => {
    if (!runtime) return Boolean(item.project) === projects;
    return (
      serviceRuntime(item) === runtime &&
      [item.name, item.working_dir, item.description, item.exec_start].some((value) =>
        value.toLowerCase().includes(query),
      )
    );
  });
  const projectsById = new Map<string, DaemonItem>();
  // Rollback targets can be in another runtime or outside the current search.
  for (const item of items) if (item.project) projectsById.set(item.project.id, item);
  const selected =
    focus && visible.find((item) => (projects ? item.project?.id : item.name) === focus);
  const { rows, pagination } = useTablePage(
    selected ? [selected, ...visible.filter((item) => item !== selected)] : visible,
    JSON.stringify([runtime, projects, focus, query]),
    runtime ? 'runtimes.services' : 'system.daemons',
  );

  const {
    loading,
    loadError,
    refresh,
    refreshNow: load,
  } = usePolling(
    useCallback(async (read: PollFetcher) => {
      setItems(await read<DaemonItem[]>('/toolbox/daemons'));
    }, []),
    { pollMs: 15000, delayMs: 0, paused: !!pending || !!editor || !!publishing },
  );

  async function control(item: DaemonItem, action: string) {
    setPending(item.name);
    try {
      await api.post(daemonPath(item) + '/' + action, { revision: item.revision });
      toast.success(t('common.actionCompleted'));
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      await load();
      setPending('');
    }
  }

  return (
    <Card>
      <CardHeader>
        {!runtime && (
          <CardTitle className="text-sm">
            {t(projects ? 'runtime.projectHosting' : 'sysx.daemonsTitle')}
          </CardTitle>
        )}
        <div className="flex flex-wrap items-center gap-2">
          {!runtime && <RefreshButton loading={loading || !!pending} onClick={refresh} />}
          <Button
            size="sm"
            disabled={!!pending}
            onClick={() => setEditor({ createProject: projects || !!runtime })}
          >
            <Plus weight="bold" className="size-3.5" />
            {t(projects || runtime ? 'project.create' : 'sysx.addDaemon')}
          </Button>
          {runtime && (
            <Button
              size="sm"
              variant="outline"
              disabled={!!pending}
              onClick={() => setEditor({ createProject: false })}
            >
              <Plus weight="bold" className="size-3.5" />
              {t('sysx.addDaemon')}
            </Button>
          )}
        </div>
        {runtime && (
          <div className="flex min-w-0 items-center gap-2 max-sm:w-full">
            <SearchField value={search} onChange={setSearch} label={t('runtimes.search')} />
            <RefreshButton compact loading={loading || !!pending} onClick={refresh} />
          </div>
        )}
      </CardHeader>
      <CardContent className="p-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('common.name')}</TableHead>
              <TableHead>{t(projects ? 'project.endpoint' : 'sysx.daemonCommand')}</TableHead>
              <TableHead>{t('sysx.daemonUser')}</TableHead>
              <TableHead>{t('common.status')}</TableHead>
              <TableHead className="text-right">{t('common.actions')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {loadError ? (
              <TableRow>
                <TableCell colSpan={5}>
                  <div
                    className="flex flex-wrap items-center justify-center gap-3 py-8 text-sm"
                    role="alert"
                  >
                    <span className="text-destructive">{loadError}</span>
                    <Button size="sm" variant="outline" onClick={refresh}>
                      {t('common.refresh')}
                    </Button>
                  </div>
                </TableCell>
              </TableRow>
            ) : loading && !items.length ? (
              <TableRow>
                <TableCell colSpan={5} className="py-10 text-center text-muted-foreground">
                  {t('common.loading')}
                </TableCell>
              </TableRow>
            ) : !rows.length ? (
              <TableRow>
                <TableCell colSpan={5} className="py-10 text-center text-muted-foreground">
                  {t(query ? 'common.noResults' : projects ? 'project.empty' : 'common.empty')}
                </TableCell>
              </TableRow>
            ) : (
              rows.map((d) => {
                const unavailable =
                  !!pending ||
                  loading ||
                  ['unknown', 'unavailable', 'transitioning'].includes(d.status);
                const canStart = !unavailable && d.status !== 'running';
                const canStop = !unavailable && !['stopped', 'failed'].includes(d.status);
                const canRestart = !unavailable && d.status !== 'stopped';
                const affected = d.websites
                  .filter((site) => site.enabled)
                  .map((site) => site.domain);
                const caution = affected.length
                  ? {
                      description: t('project.impact') + ' ' + affected.join(', '),
                      destructive: true,
                    }
                  : null;
                return (
                  <TableRow key={d.unit} className={selected === d ? 'bg-muted/50' : undefined}>
                    <TableCell>
                      <div className="font-mono font-medium">{d.name}</div>
                      {d.project?.origin && (
                        <div className="flex items-center gap-1 text-xs text-muted-foreground">
                          <GitBranch className="size-3.5" aria-hidden />
                          {t('project.from', { name: d.project.origin.name })}
                        </div>
                      )}
                      {d.project?.git && (
                        <div
                          className="max-w-60 truncate font-mono text-xs text-muted-foreground"
                          title={[
                            d.project.git.url,
                            d.project.git.subdirectory,
                            d.project.git.commit,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        >
                          {d.project.git.branch} · {d.project.git.commit.slice(0, 12)}
                          {d.project.git.subdirectory && ' · ' + d.project.git.subdirectory}
                        </div>
                      )}
                      {d.working_dir && (
                        <Link
                          className="block max-w-60 truncate font-mono text-xs text-primary hover:underline"
                          to={'/files?' + new URLSearchParams({ path: d.working_dir })}
                          title={d.working_dir}
                        >
                          {d.working_dir}
                        </Link>
                      )}
                      <div className="text-xs text-muted-foreground">{d.description || d.unit}</div>
                      {(d.pid || d.restarts != null || d.memory_current_mb != null) && (
                        <div className="text-xs text-muted-foreground">
                          {d.pid ? 'PID ' + d.pid : ''}
                          {d.memory_current_mb != null ? ' · ' + d.memory_current_mb + ' MiB' : ''}
                          {d.restarts != null ? ' · ' + t('sysx.restarts') + ' ' + d.restarts : ''}
                        </div>
                      )}
                      {d.enabled != null && (
                        <div className="text-xs text-muted-foreground">
                          {d.enabled ? t('common.enabled') : t('common.disabled')}
                        </div>
                      )}
                      {(d.memory_limit_mb != null || d.restart_max != null) && (
                        <div className="text-xs text-muted-foreground">
                          {[
                            d.memory_limit_mb != null && d.memory_limit_mb + ' MiB',
                            d.restart_max != null && t('sysx.burst') + ' ' + d.restart_max,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </div>
                      )}
                    </TableCell>
                    {d.project ? (
                      <TableCell>
                        <ProjectEndpoint
                          key={[d.revision, d.pid, d.status, d.restarts].join('-')}
                          item={d}
                          projects={projectsById}
                          disabled={!!pending || loading}
                          onReturn={setPublishing}
                        />
                        <p
                          className="max-w-64 truncate font-mono text-xs text-muted-foreground"
                          title={d.exec_start}
                        >
                          {d.exec_start}
                        </p>
                      </TableCell>
                    ) : (
                      <TableCell
                        className="max-w-72 truncate font-mono text-xs"
                        title={d.exec_start}
                      >
                        {d.exec_start}
                      </TableCell>
                    )}
                    <TableCell className="font-mono text-xs" title={d.user}>
                      {d.project?.dynamic_user ? t('project.dynamic') : d.user || 'root'}
                    </TableCell>
                    <TableCell>
                      <Badge
                        variant={
                          d.status === 'running'
                            ? 'success'
                            : d.status === 'failed'
                              ? 'destructive'
                              : d.status === 'transitioning'
                                ? 'warning'
                                : 'secondary'
                        }
                        title={d.status_error || undefined}
                      >
                        {d.status === 'running'
                          ? t('apps.status.running')
                          : d.status === 'failed'
                            ? t('sysx.failed')
                            : d.status === 'transitioning'
                              ? t('sysx.transitioning')
                              : d.status === 'unknown'
                                ? t('sysx.unknown')
                                : d.status === 'unavailable'
                                  ? t('sysx.unavailable')
                                  : t('apps.status.stopped')}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="inline-flex items-center justify-end gap-1.5">
                        {d.project && (
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={unavailable || d.status !== 'running'}
                            onClick={() => setPublishing({ item: d })}
                          >
                            {t('project.publish')}
                          </Button>
                        )}
                        {canStart ? (
                          <AsyncButton
                            size="sm"
                            variant="outline"
                            disabled={!canStart}
                            onClick={() => control(d, 'start')}
                          >
                            <Play className="size-3.5 text-success" />
                            {t('sysx.start')}
                          </AsyncButton>
                        ) : (
                          <AsyncButton
                            size="sm"
                            variant="outline"
                            disabled={!canRestart}
                            confirm={
                              caution
                                ? { ...caution, title: t('sysx.restart') + ' · ' + d.name }
                                : undefined
                            }
                            onClick={() => control(d, 'restart')}
                          >
                            <ArrowsClockwise className="size-3.5" />
                            {t('sysx.restart')}
                          </AsyncButton>
                        )}
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={unavailable}
                          onClick={() => setEditor({ editing: d })}
                        >
                          <PencilSimple className="size-3.5" />
                          {t('common.edit')}
                        </Button>
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button
                              type="button"
                              size="icon-sm"
                              variant="ghost"
                              aria-label={t('common.actions') + ' · ' + d.name}
                              title={t('common.actions')}
                            >
                              <DotsThree weight="bold" className="size-4" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end" className="min-w-44">
                            {d.project && (
                              <DropdownMenuItem
                                disabled={unavailable}
                                onSelect={() => setEditor({ base: d })}
                              >
                                <GitBranch className="size-4" />
                                {t('project.prepare')}
                              </DropdownMenuItem>
                            )}
                            {canStart && (
                              <DropdownMenuItem
                                disabled={!canRestart}
                                onSelect={async () => {
                                  if (caution) {
                                    const ok = await confirm({
                                      ...caution,
                                      title: t('sysx.restart') + ' · ' + d.name,
                                    });
                                    if (!ok) return;
                                  }
                                  await control(d, 'restart');
                                }}
                              >
                                <ArrowsClockwise className="size-4" />
                                {t('sysx.restart')}
                              </DropdownMenuItem>
                            )}
                            <DropdownMenuItem
                              disabled={!canStop}
                              onSelect={async () => {
                                if (caution) {
                                  const ok = await confirm({
                                    ...caution,
                                    title: t('sysx.stop') + ' · ' + d.name,
                                  });
                                  if (!ok) return;
                                }
                                await control(d, 'stop');
                              }}
                            >
                              <Stop className="size-4 text-destructive" />
                              {t('sysx.stop')}
                            </DropdownMenuItem>
                            <DropdownMenuItem asChild>
                              <Link to={hostLogLink(d.unit)}>
                                <ArrowSquareOut className="size-4" />
                                {t('sysx.viewLogs')}
                              </Link>
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                              variant="destructive"
                              disabled={!!pending || loading || !!d.websites.length}
                              title={d.websites.length ? t('project.linked') : undefined}
                              onSelect={async () => {
                                const ok = await confirm({
                                  title: t('common.delete') + ' · ' + d.name,
                                  description: d.project
                                    ? t('project.keepFiles', { path: d.working_dir })
                                    : d.unit,
                                  destructive: true,
                                });
                                if (!ok) return;
                                await control(d, 'delete');
                              }}
                            >
                              <Trash className="size-4" />
                              {t('common.delete')}
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })
            )}
          </TableBody>
        </Table>
      </CardContent>
      {pagination && <TablePagination {...pagination} />}
      {runtime && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t px-4 py-3 text-xs text-muted-foreground">
          {t('runtimes.assignHint')}
          <Link className="text-primary hover:underline" to="/system?tab=projects">
            {t('runtime.projectHosting')}
          </Link>
          <Link className="text-primary hover:underline" to="/system?tab=daemons">
            {t('sysx.tabDaemons')}
          </Link>
        </div>
      )}

      <DialogPresence>
        {editor && (
          <DaemonEditor
            {...editor}
            items={items}
            projects={editor.createProject ?? !!(editor.base ?? editor.editing)?.project}
            initialRuntime={editor.editing ? undefined : runtime}
            onClose={() => setEditor(undefined)}
            onQueued={(id) => {
              setEditor(undefined);
              setReleaseTask(id);
            }}
            onSaved={load}
          />
        )}
      </DialogPresence>
      <DialogPresence>
        {publishing && (
          <ProjectPublish {...publishing} onClose={() => setPublishing(undefined)} onSaved={load} />
        )}
      </DialogPresence>
      <DialogPresence>
        {releaseTask && (
          <Suspense fallback={null}>
            <TaskLogDialog
              taskId={releaseTask}
              initialAction="project.release"
              onClose={() => setReleaseTask(undefined)}
              onCompleted={refresh}
            />
          </Suspense>
        )}
      </DialogPresence>
    </Card>
  );
}
