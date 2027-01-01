import { usePanelCacheState } from '@/hooks/use-panel-cache-state';
import { useMemo, useState } from 'react';
import { useI18n } from '@/hooks/use-i18n';
import { usePageSize } from '@/hooks/use-table-page';
import { TablePagination } from '@/components/common/table-pagination';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { DialogPresence, Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { matchingTaskActions, taskStatusLabels } from '@/lib/tasks/actions';
import type { AgentTarget } from '@/lib/agent-target';
import {
  InventoryTable,
  type InventoryKind,
  type InventoryPage,
  type RemoteTask,
  type Schedule,
} from './inventory-table';
import { useReport } from './use-agent-report';
import { ReportStatus } from './report-status';
import { RemoteTaskLog, RemoteTaskLogView } from './remote-task-log';

type ResourcePage = { available: false } | ({ available: true } & InventoryPage);

export function RemoteInventory({
  node,
  kind,
  schedule,
  onSelectLog,
}: {
  node: AgentTarget;
  kind: InventoryKind;
  schedule?: Schedule;
  onSelectLog?: (task: RemoteTask) => void;
}) {
  const { t } = useI18n();
  const [page, setPage] = useState(1);
  const [size, setSize] = usePageSize(schedule ? 'nodes.scheduleHistory' : `nodes.${kind}`);
  const [search, setSearch] = usePanelCacheState('search', schedule ? 'nodes.scheduleHistory' : 'nodes.' + kind, '');
  const [status, setStatus] = useState('');
  const [job, setJob] = useState<Schedule>();
  const [historyLog, setHistoryLog] = useState<RemoteTask>();
  const [detail, setDetail] = useState<RemoteTask>();
  const term = search.trim();
  const actions = useMemo(
    () => (kind === 'tasks' && term ? matchingTaskActions(term, t) : undefined),
    [kind, term, t],
  );
  const report = useReport<ResourcePage>(
    node,
    'inventory.list',
    {
      kind,
      search: term,
      actions,
      status,
      page,
      page_size: size,
      schedule_id: schedule?.id,
    },
    (snapshot) =>
      kind === 'tasks' && page === 1 && !detail && snapshot?.available !== false ? 10000 : 0,
    term ? 250 : 0,
  );
  const data = report.data?.available ? report.data : undefined;
  const title = schedule
    ? t('jobs.history')
    : kind === 'apps'
      ? t('dash.quickAppsInstalled')
      : t(`nav.${kind}`);
  const filterLabels =
    kind === 'tasks'
      ? taskStatusLabels
      : kind === 'backups'
        ? ({
            all: 'tasks.all',
            uploading: 'fs.uploading',
            partial: 'status.partial',
            success: 'tasks.success',
            failed: 'tasks.failed',
          } as const)
        : undefined;

  return (
    <Card className={schedule ? 'border-0 shadow-none' : undefined}>
      <CardHeader className="flex-wrap gap-2">
        <CardTitle className="min-w-0">
          <span className="truncate">
            {node.name} · {title}
          </span>
          <Badge variant="outline">{t('set.scopeRead')}</Badge>
        </CardTitle>
        <ReportStatus report={report} />
      </CardHeader>
      {report.data?.available === false ? (
        <CardContent role="status" className="text-sm text-muted-foreground">
          {t('agx.panelMissing')}
        </CardContent>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2 px-card pb-3">
            <Input
              type="search"
              value={search}
              className="min-w-36 flex-1 sm:max-w-sm"
              placeholder={t(kind === 'tasks' ? 'tasks.searchPlaceholder' : 'agx.filter')}
              aria-label={t('agx.filter')}
              onChange={(event) => {
                setSearch(event.target.value);
                setPage(1);
              }}
            />
            {filterLabels && (
              <NativeSelect
                wrapperClassName="w-fit max-w-full"
                value={status}
                aria-label={t('common.status')}
                onChange={(event) => {
                  setStatus(event.target.value);
                  setPage(1);
                }}
              >
                {Object.entries(filterLabels).map(([value, label]) => (
                  <NativeSelectOption key={value} value={value === 'all' ? '' : value}>
                    {t(label)}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            )}
            {(term || status) && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setSearch('');
                  setStatus('');
                  setPage(1);
                }}
              >
                {t('containers.clearFilters')}
              </Button>
            )}
          </div>
          {data && (
            <>
              {data.kind === 'tasks' && !data.logs && data.items.length > 0 && (
                <p className="px-card pb-3 text-xs text-muted-foreground">{t('agx.logScope')}</p>
              )}
              {data.items.length ? (
                <InventoryTable data={data} onHistory={setJob} onLog={onSelectLog ?? setDetail} />
              ) : (
                <p className="py-8 text-center text-sm text-muted-foreground" role="status">
                  {t(term || status ? 'containers.noMatches' : 'common.empty')}
                </p>
              )}
              <TablePagination
                total={data.total}
                page={data.page}
                pageSize={data.page_size}
                onPageChange={setPage}
                onPageSizeChange={setSize}
              />
            </>
          )}
        </>
      )}
      <DialogPresence>
        {job && (
          <Dialog
            open
            onOpenChange={(open) => {
              if (!open) {
                setHistoryLog(undefined);
                setJob(undefined);
              }
            }}
          >
            <DialogContent
              drawer
              scrollable={false}
              className={historyLog ? 'max-w-4xl' : 'max-w-5xl'}
              aria-describedby={undefined}
            >
              {historyLog ? (
                <RemoteTaskLogView
                  node={node}
                  task={historyLog}
                  onBack={() => setHistoryLog(undefined)}
                  onClose={() => {
                    setHistoryLog(undefined);
                    setJob(undefined);
                  }}
                />
              ) : (
                <>
                  <div className="flex min-h-16 shrink-0 items-center border-b border-border/80 px-5 pr-14 sm:px-6">
                    <DialogTitle className="truncate text-base font-semibold">
                      {job.name} · #{job.id}
                    </DialogTitle>
                  </div>
                  <div className="min-h-0 flex-1 overflow-y-auto p-5 sm:p-6">
                    <RemoteInventory
                      node={node}
                      kind="tasks"
                      schedule={job}
                      onSelectLog={setHistoryLog}
                    />
                  </div>
                </>
              )}
            </DialogContent>
          </Dialog>
        )}
      </DialogPresence>
      <DialogPresence>
        {detail && (
          <RemoteTaskLog
            node={node}
            task={detail}
            onClose={() => {
              setDetail(undefined);
              if (detail.status === 'running') report.reload();
            }}
          />
        )}
      </DialogPresence>
    </Card>
  );
}
