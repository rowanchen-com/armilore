import { lazy, Suspense, useCallback, useState } from 'react';
import {
  ArrowsClockwise,
  ArrowSquareOut,
  GitBranch,
  PencilSimple,
  Play,
  Plus,
  Stop,
  Trash,
} from '@phosphor-icons/react';
import { Link } from 'react-router';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/common/async-button';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { DaemonEditor } from './daemons/editor';
import { ProjectEndpoint } from './daemons/endpoint';
import { hostLogLink } from '@/components/logs/log-utils';
import { ProjectPublish, type Publication } from './daemons/publish';
import { daemonPath, type DaemonItem } from './daemons/types';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useI18n } from '@/hooks/use-i18n';
import { api } from '@/lib/api';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { RefreshButton } from '@/components/common/refresh-button';

const TaskLogDialog = lazy(async () => ({
  default: (await import('@/components/tasks/task-log-dialog')).TaskLogDialog,
}));

export function DaemonsTab({
  projects = false,
  focus,
}: { projects?: boolean; focus?: string | null } = {}) {
  const { t } = useI18n();
  const [items, setItems] = useState<DaemonItem[]>([]);
  const [editor, setEditor] = useState<{ editing?: DaemonItem; base?: DaemonItem }>();
  const [publishing, setPublishing] = useState<Publication>();
  const [pending, setPending] = useState('');
  const [releaseTask, setReleaseTask] = useState<number>();
  const visible = items.filter((item) => Boolean(item.project) === projects);
  const projectsById = new Map<string, DaemonItem>();
  if (projects)
    for (const item of visible) if (item.project) projectsById.set(item.project.id, item);
  const selected =
    focus && visible.find((item) => (projects ? item.project?.id : item.name) === focus);
  const rows = selected ? [selected, ...visible.filter((item) => item !== selected)] : visible;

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
      toast.success(t('common.success'));
    } finally {
      await load();
      setPending('');
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-sm">
          {t(projects ? 'runtime.projectHosting' : 'sysx.daemonsTitle')}
        </CardTitle>
        <div className="flex items-center gap-2">
          <RefreshButton loading={loading || !!pending} onClick={refresh} />
          <Button size="sm" disabled={!!pending} onClick={() => setEditor({})}>
            <Plus weight="bold" className="size-3.5" />
            {t(projects ? 'project.create' : 'sysx.addDaemon')}
          </Button>
        </div>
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
                  {t(projects ? 'project.empty' : 'common.empty')}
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
                      {d.project && (
                        <Link
                          className="block max-w-60 truncate font-mono text-xs text-primary hover:underline"
                          to={'/files?' + new URLSearchParams({ path: d.working_dir })}
                          title={d.working_dir}
                        >
                          {d.working_dir}
                        </Link>
                      )}
                      <div className="text-2xs text-muted-foreground">
                        {d.description || d.unit}
                      </div>
                      {(d.pid || d.restarts != null || d.memory_current_mb != null) && (
                        <div className="text-2xs text-muted-foreground">
                          {d.pid ? 'PID ' + d.pid : ''}
                          {d.memory_current_mb != null ? ' · ' + d.memory_current_mb + ' MiB' : ''}
                          {d.restarts != null ? ' · ' + t('sysx.restarts') + ' ' + d.restarts : ''}
                        </div>
                      )}
                      {d.enabled != null && (
                        <div className="text-2xs text-muted-foreground">
                          {d.enabled ? t('common.enabled') : t('common.disabled')}
                        </div>
                      )}
                      {(d.memory_limit_mb != null || d.restart_max != null) && (
                        <div className="text-2xs text-muted-foreground">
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
                        dot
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
                      <div className="inline-flex flex-wrap items-center justify-end gap-1">
                        {d.project && (
                          <Button
                            size="xs"
                            variant="outline"
                            disabled={unavailable || d.status !== 'running'}
                            onClick={() => setPublishing({ item: d })}
                          >
                            {t('project.publish')}
                          </Button>
                        )}
                        {d.project && (
                          <Button
                            size="icon-sm"
                            variant="outline"
                            title={t('project.prepare')}
                            aria-label={t('project.prepare') + ' · ' + d.name}
                            disabled={unavailable}
                            onClick={() => setEditor({ base: d })}
                          >
                            <GitBranch className="size-3.5" />
                          </Button>
                        )}
                        <Button
                          size="icon-sm"
                          variant="outline"
                          title={t('common.edit')}
                          aria-label={t('common.edit') + ' ' + d.name}
                          disabled={unavailable}
                          onClick={() => setEditor({ editing: d })}
                        >
                          <PencilSimple className="size-3.5" />
                        </Button>
                        <AsyncButton
                          size="icon-sm"
                          variant="outline"
                          title={t('sysx.start')}
                          disabled={!canStart}
                          aria-label={t('sysx.start') + ' · ' + d.name}
                          onClick={() => control(d, 'start')}
                        >
                          <Play className="size-3.5" />
                        </AsyncButton>
                        <AsyncButton
                          size="icon-sm"
                          variant="outline"
                          title={t('sysx.stop')}
                          disabled={!canStop}
                          aria-label={t('sysx.stop') + ' · ' + d.name}
                          confirm={
                            caution
                              ? { ...caution, title: t('sysx.stop') + ' · ' + d.name }
                              : undefined
                          }
                          onClick={() => control(d, 'stop')}
                        >
                          <Stop className="size-3.5" />
                        </AsyncButton>
                        <AsyncButton
                          size="icon-sm"
                          variant="outline"
                          title={t('sysx.restart')}
                          disabled={!canRestart}
                          aria-label={t('sysx.restart') + ' · ' + d.name}
                          confirm={
                            caution
                              ? { ...caution, title: t('sysx.restart') + ' · ' + d.name }
                              : undefined
                          }
                          onClick={() => control(d, 'restart')}
                        >
                          <ArrowsClockwise className="size-3.5" />
                        </AsyncButton>
                        <Button asChild size="icon-sm" variant="outline" title={t('sysx.viewLogs')}>
                          <Link
                            aria-label={t('sysx.viewLogs') + ' · ' + d.name}
                            to={hostLogLink(d.unit)}
                          >
                            <ArrowSquareOut className="size-3.5" />
                          </Link>
                        </Button>
                        <AsyncButton
                          size="icon-sm"
                          variant="ghost"
                          disabled={!!pending || loading || !!d.websites.length}
                          title={t(d.websites.length ? 'project.linked' : 'common.delete')}
                          confirm={{
                            title: t('common.delete') + ' · ' + d.name,
                            description: d.project
                              ? t('project.keepFiles', { path: d.working_dir })
                              : d.unit,
                            destructive: true,
                          }}
                          aria-label={t('common.delete') + ' · ' + d.name}
                          onClick={() => control(d, 'delete')}
                        >
                          <Trash className="text-destructive" />
                        </AsyncButton>
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })
            )}
          </TableBody>
        </Table>
      </CardContent>

      {editor && (
        <DaemonEditor
          {...editor}
          items={items}
          projects={projects}
          onClose={() => setEditor(undefined)}
          onQueued={(id) => {
            setEditor(undefined);
            setReleaseTask(id);
          }}
          onSaved={load}
        />
      )}
      {publishing && (
        <ProjectPublish {...publishing} onClose={() => setPublishing(undefined)} onSaved={load} />
      )}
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
    </Card>
  );
}
