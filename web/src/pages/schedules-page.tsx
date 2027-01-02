import { usePanelCacheState } from '@/hooks/use-panel-cache-state';
import { DialogPresence } from '@/components/ui/dialog';
import { getCachedResponse } from '@/lib/query-cache';
import { Link, useSearchParams } from 'react-router';
import { useCallback, useState } from 'react';
import {
  ClockCounterClockwise,
  Copy,
  DotsThree,
  Pause,
  Play,
  Plus,
  Trash as Trash2,
} from '@phosphor-icons/react';
import { toast } from 'sonner';
import { RefreshButton } from '@/components/common/refresh-button';
import { SearchField } from '@/components/common/search-field';
import { TablePagination } from '@/components/common/table-pagination';
import { useTablePage } from '@/hooks/use-table-page';

import type { SiteGroup } from '@/components/websites/types';
import { ChannelManager } from '@/components/notifications/channel-manager';
import { ScheduleEditor } from '@/components/schedules/schedule-editor';
import { ScriptLibrary } from '@/components/schedules/script-library';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  saveSchedule,
  newJob,
  emptyCall,
  type HttpCall,
  siteBackupJob,
  type ScheduleItem,
  timingMessage,
} from '@/lib/schedules/jobs';
import { AsyncButton } from '@/components/common/async-button';
import { StatusBadge } from '@/components/common/status-badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import type { StorageTarget } from '@/lib/backup-storage';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useI18n } from '@/hooks/use-i18n';
import { api, ApiRequestError, errorMessage } from '@/lib/api';
import { useConfirm } from '@/hooks/use-confirm';
import { TaskLogDialog } from '@/components/tasks/task-log-dialog';
import { ScheduleHistory } from '@/components/schedules/schedule-history';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { ruleLabel } from '@/lib/schedules/rules';
import { browserZone, formatTimestamp } from '@/lib/format';

type StoredSchedule = ScheduleItem & { id: number; revision: number };

export function SchedulesPage() {
  const { t, locale } = useI18n();
  const confirm = useConfirm();
  const [tab, setTab] = useState('jobs');
  const [items, setItems] = useState<StoredSchedule[]>(
    () => getCachedResponse<StoredSchedule[]>('/schedules') ?? [],
  );
  const [targets, setTargets] = useState<StorageTarget[]>(
    () => getCachedResponse<StorageTarget[]>('/backup-targets') ?? [],
  );
  const [draft, edit] = useState<ScheduleItem | null>(null);
  const [busy, setBusy] = useState<Set<number>>(new Set());
  function mark(id: number, value: boolean) {
    setBusy((prev) => {
      const next = new Set(prev);
      if (value) next.add(id);
      else next.delete(id);
      return next;
    });
  }
  const [history, setHistory] = useState<{ job: ScheduleItem; errors?: boolean }>();
  const [log, setLog] = useState<{ id: number; title: string }>();
  const [search, setSearch] = usePanelCacheState('search', 'schedules', '');
  const [onlyUndelivered, setOnlyUndelivered] = useState(false);
  const [params, setParams] = useSearchParams();
  const group = Number(params.get('group'));
  const jobId = Number(params.get('job'));
  const grouped = Number.isSafeInteger(group) && group > 0;
  const [groups, setGroups] = useState<SiteGroup[]>();
  const readGroups = useCallback(
    async (read: PollFetcher) => {
      if (grouped) setGroups(await read<SiteGroup[]>('/websites/groups'));
    },
    [grouped],
  );
  const { loadError: groupError, refresh: reloadGroups } = usePolling(readGroups, {
    delayMs: 0,
    pollMs: 0,
  });
  const currentGroup = groups?.find((g) => g.id === group);
  function retentionLabel(row: ScheduleItem) {
    if (row.action !== 'object_backup' || !row.storage_id || (row.local_retain ?? -1) < 0)
      return '';
    return t('jobs.copyCounts', { cloud: row.retain || '∞', local: row.local_retain ?? 0 });
  }
  function missingStorage(row: ScheduleItem) {
    return (
      row.action === 'object_backup' &&
      !!row.storage_id &&
      !targets.some((item) => item.id === row.storage_id)
    );
  }
  function executionSummary(row: ScheduleItem) {
    const messages: string[] = [];
    if (row.include_site_databases) messages.push(t('jobs.siteDbPolicy'));
    if (row.website_database) {
      messages.push(
        [row.target, row.website_database.profile, row.website_database.name].join(' / '),
        t('bk.pairHint'),
      );
    }
    if (row.project_revision) {
      if (row.backup_scope === 'compose') messages.push(t('bk.composePause'), t('bk.composeScope'));
      else messages.push(t('bk.projectSchedule'));
    } else if (row.action === 'http' && row.target) messages.push(row.target);
    const copies = retentionLabel(row);
    if (copies)
      messages.push(
        copies,
        t('jobs.localPolicy'),
        ...(row.local_retain === 0 ? [t('jobs.cloudOnly')] : []),
      );
    return messages.join('\n') || undefined;
  }
  const targetLabel = (item: ScheduleItem) =>
    item.backup_scope === 'databases'
      ? item.instance_database
        ? item.instance_database.source.name +
          ' / ' +
          (item.instance_database.all ? t('jobs.allDbs') : item.instance_database.names.join(', '))
        : item.database_targets
            ?.map(
              (item) =>
                item.profile + ' / ' + (item.all ? t('jobs.allDbs') : item.names.join(', ')),
            )
            .join(' · ')
      : item.backup_scope !== 'websites'
        ? item.target
        : item.target === 'all'
          ? t('jobs.allSites')
          : item.selection?.labels?.join(', ');
  const term = search.trim().toLowerCase();
  const matching = items.filter(
    (item) =>
      (!jobId || item.id === jobId) &&
      (!grouped || item.selection?.website_group_ids.includes(group)) &&
      [
        item.name,
        targetLabel(item),
        item.database_name,
        item.website_database?.name,
        item.website_database?.profile,
        item.expression,
        item.timezone,
        item.notice?.name,
      ].some((value) => value?.toLowerCase().includes(term)),
  );
  const undelivered = matching.reduce((sum, row) => sum + (row.notice_errors ?? 0), 0);
  const visible = onlyUndelivered ? matching.filter((row) => row.notice_errors) : matching;
  const page = useTablePage(visible, JSON.stringify([group, onlyUndelivered, term]), 'schedules');
  const readSchedules = useCallback(async (read: PollFetcher) => {
    setItems(await read<StoredSchedule[]>('/schedules'));
  }, []);
  const readStorage = useCallback(async (read: PollFetcher) => {
    setTargets(await read<StorageTarget[]>('/backup-targets'));
  }, []);
  const {
    loadError: error,
    refresh,
    refreshSilent,
    loading,
  } = usePolling(readSchedules, {
    trackProgress: true,
    delayMs: 0,
    pollMs: 10000,
  });
  const storage = usePolling(readStorage, { delayMs: 0, pollMs: 0 });

  async function openSchedule(item: StoredSchedule, copy = false) {
    if (busy.has(item.id)) return;
    let row = item;
    if (row.action === 'shell') {
      mark(row.id, true);
      try {
        const script = await api.get<string>(
          '/schedules/' + row.id + '/script?revision=' + row.revision,
          true,
        );
        row = { ...row, script };
      } catch (error) {
        toast.error(errorMessage(error));
        refresh();
        return;
      } finally {
        mark(row.id, false);
      }
    }
    if (row.action === 'http') {
      mark(row.id, true);
      try {
        const calls = await api.get<HttpCall[]>(
          '/schedules/' + row.id + '/requests?revision=' + row.revision,
          true,
        );
        row = { ...row, http_requests: calls };
      } catch (error) {
        if (copy || !(error instanceof ApiRequestError) || error.status !== 422) {
          toast.error(errorMessage(error));
          refresh();
          return;
        }
        if (
          !(await confirm({
            title: t('jobs.httpReset'),
            description: t('jobs.httpResetHint'),
            confirmText: t('common.edit'),
          }))
        )
          return;
        row = { ...row, http_requests: [emptyCall()], enabled: false };
      } finally {
        mark(row.id, false);
      }
    }
    edit(
      copy
        ? {
            ...row,
            id: undefined,
            revision: undefined,
            name: t('jobs.copyName', { name: row.name }).slice(0, 100),
            enabled: false,
          }
        : row,
    );
  }

  async function perform(row: StoredSchedule, op: 'save' | 'remove' | 'run') {
    if (busy.has(row.id)) return;
    mark(row.id, true);
    try {
      if (op === 'remove') await api.delete('/schedules/' + row.id + '?revision=' + row.revision);
      else if (op === 'run') {
        const task = await api.post<{ id: number }>('/schedules/' + row.id + '/run', {
          revision: row.revision,
        });
        setLog({ id: task.id, title: row.name });
        toast.success(t('jobs.queued') + ' #' + task.id);
      } else if (!row.enabled) {
        await api.put('/schedules/' + row.id + '/pause', { revision: row.revision });
      } else {
        await saveSchedule(row, targets);
      }
      if (op !== 'run') toast.success(t(op === 'remove' ? 'jobs.removed' : 'jobs.changed'));
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      refresh();
      mark(row.id, false);
    }
  }

  return (
    <Card>
      <CardHeader className="flex-wrap gap-3">
        <div>
          <Tabs value={tab} onValueChange={setTab}>
            <TabsList>
              <TabsTrigger value="jobs">{t('nav.schedules')}</TabsTrigger>
              <TabsTrigger value="library">{t('jobs.library')}</TabsTrigger>
            </TabsList>
          </Tabs>
          {tab === 'jobs' && (
            <p className="mt-2 text-xs text-muted-foreground">
              {t('jobs.hint')} {t('jobs.localTime', { zone: browserZone() })}
            </p>
          )}
        </div>
        {tab === 'jobs' && (
          <div className="flex max-w-full flex-wrap items-center gap-2">
            {!!jobId && (
              <Button size="sm" variant="secondary" onClick={() => setParams({})}>
                #{jobId} ×
              </Button>
            )}
            {grouped && (
              <Button size="sm" variant="secondary" onClick={() => setParams({})}>
                <span className="max-w-48 truncate">
                  {t('siteGroup.title')} · {currentGroup?.name ?? '#' + group}
                </span>{' '}
                ×
              </Button>
            )}
            {(onlyUndelivered || undelivered > 0) && (
              <Button
                type="button"
                size="sm"
                variant={onlyUndelivered ? 'secondary' : 'outline'}
                className="text-destructive"
                aria-pressed={onlyUndelivered}
                onClick={() => setOnlyUndelivered(!onlyUndelivered)}
              >
                {t('notice.failures', { n: undelivered })}
                {onlyUndelivered && ' ×'}
              </Button>
            )}
            <SearchField
              label={t('jobs.filter')}
              value={search}
              onChange={setSearch}
              className="w-52 max-w-full sm:w-52"
            />
            <RefreshButton
              compact
              loading={loading}
              onClick={() => {
                refresh();
                storage.refresh();
                reloadGroups();
              }}
            />
            <ChannelManager size="default" onChanged={() => refresh()} />
            <Button
              disabled={grouped && !currentGroup}
              onClick={() => edit(grouped ? siteBackupJob([], group) : newJob())}
            >
              <Plus weight="bold" />
              {t('jobs.newSchedule')}
            </Button>
          </div>
        )}
      </CardHeader>
      {tab === 'library' ? (
        <ScriptLibrary onRun={setLog} />
      ) : (
        <CardContent className="p-0">
          {(error || storage.loadError || groupError) && (
            <p role="alert" className="px-5 text-destructive">
              {error || storage.loadError || groupError}
            </p>
          )}
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('common.name')}</TableHead>
                <TableHead>{t('jobs.frequency')}</TableHead>
                <TableHead>{t('jobs.next')}</TableHead>
                <TableHead>{t('jobs.last')}</TableHead>
                <TableHead className="text-right">{t('common.actions')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {!visible.length && !error && (
                <TableRow>
                  <TableCell colSpan={5} className="py-10 text-center">
                    {t(loading ? 'common.loading' : 'common.empty')}
                  </TableCell>
                </TableRow>
              )}
              {page.rows.map((row) => (
                <TableRow key={row.id}>
                  <TableCell>
                    <strong>{row.name}</strong>
                    {row.project_revision && (
                      <div className="mt-1 text-xs font-medium text-foreground">
                        {t(
                          row.backup_scope === 'compose' ? 'bk.scopeCompose' : 'apps.backupProject',
                        )}
                      </div>
                    )}
                    {!!row.selection?.missing && (
                      <p className="text-xs text-destructive">
                        {t('jobs.missingSites', { count: row.selection.missing })}
                      </p>
                    )}
                    {row.website_database_changed && !row.website_missing && (
                      <p className="text-xs text-destructive">{t('bk.bindingChanged')}</p>
                    )}
                    {row.instance_changed && (
                      <p className="text-xs text-destructive">{t('jobs.instanceChanged')}</p>
                    )}
                    {(row.website_missing || row.app_missing) && (
                      <p className="text-xs text-destructive">
                        {t(row.app_missing ? 'bk.appMissing' : 'bk.selectAgain')}
                      </p>
                    )}
                    <div className="text-xs text-muted-foreground">
                      {row.backup_scope === 'directory'
                        ? t('bk.backupDirectory')
                        : row.backup_scope === 'databases'
                          ? t(row.instance_database ? 'sql.local' : 'jobs.dbSet')
                          : row.backup_scope === 'websites'
                            ? t(
                                row.include_site_databases
                                  ? 'jobs.websiteSetWithDb'
                                  : 'jobs.siteSet',
                              )
                            : t(`jobs.${row.action}`)}
                      {row.action === 'http' && (
                        <div className="max-w-72 truncate font-mono" title={row.target}>
                          {row.target}
                        </div>
                      )}
                      {row.action === 'object_backup' && (
                        <div className="text-xs text-muted-foreground">
                          <span
                            className="inline-block max-w-64 truncate align-bottom"
                            title={targetLabel(row)}
                          >
                            {(row.backup_scope === 'directory' || row.backup_scope === 'compose') &&
                            row.target ? (
                              <Link
                                className="hover:underline text-primary"
                                to={
                                  '/backups?' +
                                  new URLSearchParams({
                                    tab: 'objects',
                                    [row.backup_scope]: row.target,
                                  })
                                }
                              >
                                {row.target}
                              </Link>
                            ) : (
                              targetLabel(row)
                            )}
                          </span>
                          {row.website_database &&
                            ' + ' +
                              row.website_database.profile +
                              ' / ' +
                              row.website_database.name}
                          {row.whole_instance
                            ? ' / ' + t('bk.instance')
                            : row.database_name
                              ? ' / ' + row.database_name
                              : ''}{' '}
                          ·{' '}
                          {row.storage_id
                            ? (targets.find((tg) => tg.id === row.storage_id)?.name ??
                              '#' + row.storage_id)
                            : t('bk.localOnly')}
                          {retentionLabel(row) && (
                            <div className="mt-0.5 text-xs tabular-nums">{retentionLabel(row)}</div>
                          )}
                        </div>
                      )}
                    </div>
                  </TableCell>
                  <TableCell>
                    <div className="space-y-1">
                      {row.expression.split(';').map((rule, index) => (
                        <div
                          key={index}
                          title={rule}
                          className="max-w-60 break-words whitespace-normal tabular-nums"
                        >
                          {ruleLabel(rule, t, locale)}
                        </div>
                      ))}
                      <div className="text-xs text-muted-foreground">{row.timezone}</div>
                      {row.notice && row.notice.mode !== 'off' && (
                        <div
                          className="max-w-52 truncate text-xs text-muted-foreground"
                          title={row.notice.name}
                        >
                          {t(`notice.${row.notice.mode}`)} · {row.notice.name}
                          {!!row.notice.streak &&
                            (row.notice.mode === 'failed' || row.notice.mode === 'incident') && (
                              <span> · {t('notice.streak', { n: row.notice.streak })}</span>
                            )}
                        </div>
                      )}
                      {!!row.notice_errors && (
                        <button
                          type="button"
                          className="block cursor-pointer text-xs text-destructive hover:underline"
                          onClick={() => setHistory({ job: row, errors: true })}
                        >
                          {t('notice.failures', { n: row.notice_errors })}
                        </button>
                      )}
                      {row.timing_error && (
                        <div className="max-w-64 text-xs whitespace-normal text-destructive">
                          {timingMessage(t, row.timing_error)}
                        </div>
                      )}
                    </div>
                  </TableCell>
                  <TableCell>
                    {row.next
                      ? formatTimestamp(row.next)
                      : row.enabled
                        ? '—'
                        : t('common.disabled')}
                  </TableCell>
                  <TableCell>
                    {row.last_run && <div className="text-xs">{formatTimestamp(row.last_run)}</div>}
                    {row.last_status ? (
                      <button
                        className="cursor-pointer rounded-md focus-visible:ring-2"
                        title={t('tasks.log')}
                        aria-label={t('tasks.log') + ' #' + row.last_id}
                        onClick={() => row.last_id && setLog({ id: row.last_id, title: row.name })}
                      >
                        <StatusBadge status={row.last_status} />
                      </button>
                    ) : (
                      '—'
                    )}
                  </TableCell>
                  <TableCell>
                    <div className="flex items-center justify-end gap-1.5">
                      <AsyncButton
                        variant="outline"
                        size="sm"
                        disabled={
                          busy.has(row.id) ||
                          row.instance_changed ||
                          row.website_missing ||
                          row.website_database_changed ||
                          row.app_missing ||
                          missingStorage(row) ||
                          row.last_status === 'running'
                        }
                        onClick={() => perform(row, 'run')}
                      >
                        {t('jobs.run')}
                      </AsyncButton>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={busy.has(row.id) || row.last_status === 'running'}
                        onClick={() => void openSchedule(row)}
                      >
                        {t('common.edit')}
                      </Button>
                      <Button variant="outline" size="sm" onClick={() => setHistory({ job: row })}>
                        <ClockCounterClockwise className="size-4" />
                        {t('jobs.history')}
                      </Button>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            aria-label={t('common.actions')}
                            title={t('common.actions')}
                          >
                            <DotsThree weight="bold" className="size-4" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="min-w-40">
                          <DropdownMenuItem
                            disabled={
                              busy.has(row.id) ||
                              (!row.enabled && !!row.timing_error) ||
                              (!row.enabled &&
                                (row.instance_changed ||
                                  row.website_missing ||
                                  row.website_database_changed ||
                                  row.app_missing ||
                                  missingStorage(row) ||
                                  row.last_status === 'running'))
                            }
                            onSelect={async () => {
                              if (
                                !row.enabled &&
                                (row.project_revision ||
                                  row.website_database ||
                                  row.include_site_databases ||
                                  retentionLabel(row))
                              ) {
                                const ok = await confirm({
                                  title: row.name,
                                  description: executionSummary(row),
                                  confirmText: t('jobs.resume'),
                                });
                                if (!ok) return;
                              }
                              await perform({ ...row, enabled: !row.enabled }, 'save');
                            }}
                          >
                            {row.enabled ? (
                              <Pause className="size-4" />
                            ) : (
                              <Play className="size-4" />
                            )}
                            {t(row.enabled ? 'jobs.pause' : 'jobs.resume')}
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            disabled={busy.has(row.id)}
                            onSelect={() => void openSchedule(row, true)}
                          >
                            <Copy className="size-4" />
                            {t('jobs.copy')}
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem
                            variant="destructive"
                            disabled={busy.has(row.id) || row.last_status === 'running'}
                            onSelect={async () => {
                              const ok = await confirm({
                                title: t('jobs.removeTitle', { name: row.name }),
                                description: row.notice
                                  ? t('jobs.removeDesc') + ' ' + t('notice.deleteRule')
                                  : t('jobs.removeDesc'),
                                confirmText: t('common.delete'),
                                destructive: true,
                              });
                              if (!ok) return;
                              await perform(row, 'remove');
                            }}
                          >
                            <Trash2 className="size-4" />
                            {t('common.delete')}
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {page.pagination && <TablePagination {...page.pagination} />}
        </CardContent>
      )}
      <DialogPresence>
        {history && (
          <ScheduleHistory
            job={history.job}
            errorsOnly={history.errors}
            onClose={() => {
              setHistory(undefined);
              void refreshSilent();
            }}
          />
        )}
      </DialogPresence>
      <TaskLogDialog
        taskId={log?.id ?? null}
        title={log?.title}
        onClose={() => {
          setLog(undefined);
          void refreshSilent();
        }}
        onCompleted={refreshSilent}
      />
      <DialogPresence>
        {draft && (
          <ScheduleEditor
            initial={draft}
            targets={targets}
            onSaved={refresh}
            close={() => edit(null)}
          />
        )}
      </DialogPresence>
    </Card>
  );
}
