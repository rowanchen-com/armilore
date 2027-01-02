import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { ArrowLeft, CheckCircle, Info, WarningCircle } from '@phosphor-icons/react';
import { DownloadButton } from '@/components/common/download-button';
import { Link } from 'react-router';
import type { BatchResults } from '@/components/containers/container-batch';
import { BatchImageReport } from '@/components/containers/batch-image-report';
import { BackupSetReport } from '@/components/backups/backup-set-report';
import {
  MaintenanceReport,
  type MaintenanceResult,
} from '@/components/databases/maintenance-report';
import { CopyButton } from '@/components/common/copy-button';
import { StatusBadge } from '@/components/common/status-badge';

import { LogTerminalViewer } from '@/components/logs/log-terminal-viewer';
import { formatDuration, hostLogLink } from '@/lib/log-utils';
import { CancelTask } from './task-actions';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DialogPresence, Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { ProgressBar } from '@/components/ui/progress';
import { Spinner } from '@/components/ui/spinner';
import { useI18n } from '@/hooks/use-i18n';
import { archiveReport } from '@/lib/docker/image-archive';
import { taskAction, taskCompletion } from '@/lib/tasks/actions';
import { markTaskSeen, trackTaskLog } from '@/lib/tasks/activity';
import { taskDiagnostic } from '@/lib/tasks/diagnostics';
import { taskOutput } from '@/lib/tasks/output';
import type { TransferQueued } from '@/components/files/transfer-retry';
import { ApiRequestError } from '@/lib/api';

const FileTransferReport = lazy(() =>
  import('./file-transfer-report').then((m) => ({ default: m.FileTransferReport })),
);

interface TaskDetail {
  action: string;
  local_docker?: boolean;
  target?: string;
  status: string;
  output: string;
  truncated?: boolean;
  cancellable?: boolean;
  cancelling?: boolean;
  remote_batch?: boolean;
  batch?: BatchResults;
  maintenance?: MaintenanceResult[] | null;
  website_batch?: boolean;
  release?: { unit: string; project_id: string | null } | null;
  backup_record?: number | null;
  backup_set?: 'website' | 'database' | null;
  progress?: number | null;
  recovery?: 'restoring' | 'restored' | 'stopped' | 'unconfirmed' | null;
  created_at?: number;
  finished_at?: number | null;
  server_time?: number;
}

const FILE_ACTIONS = new Set([
  'files.extract',
  'files.compress',
  'files.copy',
  'files.move',
  'files.download',
]);

interface TaskLogViewProps {
  taskId: number;
  title?: string;
  initialAction?: string;
  embedded?: boolean;
  onBack?: () => void;
  onClose: () => void;
  onNavigate?: () => void;
  onCompleted?: (outcome: 'success' | 'failed', output: string) => void;
  onTransfer?: TransferQueued;
  onRestore?: () => void;
}

interface TaskLogDialogProps extends Omit<TaskLogViewProps, 'taskId' | 'embedded' | 'onBack'> {
  taskId: number | null;
}

// Keep the clock local to the label. Poll responses resync it without restarting the timer.
export function TaskDuration({
  task,
}: {
  task: Pick<TaskDetail, 'status' | 'created_at' | 'server_time' | 'finished_at'>;
}) {
  const running = task.status === 'running';
  const serverTime = task.server_time ?? 0;
  const [clock, setClock] = useState(serverTime);
  const tick = useEffectEvent(() => setClock((now) => Math.max(now + 1, serverTime)));
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [running]);

  if (!task.created_at) return null;
  return formatDuration(task.created_at, running ? Math.max(clock, serverTime) : task.finished_at);
}

export function TaskLogView(props: TaskLogViewProps) {
  return <TaskSession key={props.taskId} {...props} />;
}

export function TaskLogDialog(props: TaskLogDialogProps) {
  const compact = props.initialAction ? FILE_ACTIONS.has(props.initialAction) : false;
  return (
    <DialogPresence>
      {props.taskId !== null && (
        <Dialog open onOpenChange={(open) => !open && props.onClose()}>
          <DialogContent
            drawer
            scrollable={false}
            aria-describedby={undefined}
            className={compact ? 'max-w-2xl' : 'max-w-4xl'}
          >
            <TaskSession key={props.taskId} {...props} taskId={props.taskId} />
          </DialogContent>
        </Dialog>
      )}
    </DialogPresence>
  );
}

function TaskSession(props: TaskLogViewProps) {
  const [trail, setTrail] = useState<number[]>([]);
  const id = trail.at(-1) ?? props.taskId;
  const backHandler = trail.length ? () => setTrail((path) => path.slice(0, -1)) : props.onBack;
  return (
    <TaskLogBody
      key={id}
      {...props}
      taskId={id}
      title={trail.length ? undefined : props.title}
      onOpen={(next) => setTrail((path) => [...path, next])}
      onBack={backHandler}
    />
  );
}

function TaskLogBody({
  taskId,
  title,
  initialAction,
  embedded = false,
  onClose,
  onNavigate,
  onCompleted,
  onTransfer,
  onRestore,
  onOpen,
  onBack,
}: TaskLogViewProps & { onOpen: (id: number) => void }) {
  const { t } = useI18n();
  const [task, setTask] = useState<TaskDetail>();
  const [showLog, setShowLog] = useState(false);
  const imageReport =
    task?.batch?.updates && Object.keys(task.batch.updates).length ? task.batch : undefined;
  const hasReport = !!(imageReport || task?.backup_set || task?.maintenance?.length);
  const report = hasReport && !showLog;
  const [retryDelay, setRetryDelay] = useState(1200);
  const [endShown, setEndShown] = useState(false);
  const done = task != null && task.status !== 'running';
  const fetchTask = useCallback(
    async (read: PollFetcher) => {
      try {
        const next = await read<TaskDetail>('/tasks/' + taskId + '?full=true');
        setRetryDelay(1200);
        setTask(next);
      } catch (error) {
        if (error instanceof ApiRequestError && [401, 403, 404].includes(error.status)) {
          setRetryDelay(0);
          setTask(undefined);
        } else if (!(error instanceof DOMException && error.name === 'AbortError')) {
          setRetryDelay(5000);
        }
        throw error;
      }
    },
    [taskId],
  );
  const { loadError, refresh, loading } = usePolling(fetchTask, {
    trackProgress: false,
    pollMs: done ? 0 : retryDelay,
    delayMs: 0,
  });
  const notified = useRef(false);
  useLayoutEffect(() => trackTaskLog(taskId), [taskId]);
  useEffect(() => {
    if (!task || !done || notified.current) return;
    notified.current = true;
    markTaskSeen(taskId);
    onCompleted?.(task.status === 'success' ? 'success' : 'failed', task.output);
  }, [task, taskId, done, onCompleted]);

  // Give the viewer one frame to follow the final retained output.
  useEffect(() => {
    if (!done || report) return;
    const frame = window.requestAnimationFrame(() => setEndShown(true));
    return () => window.cancelAnimationFrame(frame);
  }, [done, report]);
  const fileAction = task?.action ?? initialAction;
  const extracting = fileAction === 'files.extract';
  const archive = fileAction === 'files.compress';
  const transferring = fileAction === 'files.copy' || fileAction === 'files.move';
  const producing = fileAction === 'files.download' || archive;
  const fileOutput = producing || extracting || transferring;
  const projectId = task?.release?.project_id;
  const projectUnit = task?.release?.unit;
  const revision =
    producing && task?.status === 'success'
      ? task.output.match(/^\[fetch revision\] ([0-9a-f]{64})$/m)?.[1]
      : undefined;
  const imageArchive =
    task?.status === 'success' && (task.action === 'image.save' || task.action === 'image.load')
      ? archiveReport(task.output)
      : undefined;
  const importDigest =
    task?.action === 'backup.sql_import'
      ? task.output.match(/^\[backup sql_sha256\] ([0-9a-f]{64})$/m)?.[1]
      : undefined;
  const digest =
    producing && task?.status === 'success'
      ? task.output.match(/^\[fetch sha256\] ([0-9a-f]{64})$/m)?.[1]
      : undefined;
  const displayed = useMemo(() => {
    if (transferring) return '';
    const raw = task?.output ?? '';
    return taskOutput(digest ? raw.replace('[fetch sha256] ' + digest, '') : raw, t, task?.action);
  }, [task?.output, task?.action, digest, t, transferring]);
  const lines = useMemo(() => (displayed ? displayed.split('\n') : []), [displayed]);
  const size = useMemo(() => new TextEncoder().encode(displayed).byteLength, [displayed]);
  const diagnostic = useMemo(
    () =>
      task && !report && !fileOutput && !loadError
        ? taskDiagnostic(task.output, task.status, t)
        : undefined,
    [task, report, fileOutput, loadError, t],
  );
  const running = task?.status === 'running';
  const destination =
    extracting || transferring
      ? (task?.target ?? '')
      : fileOutput && task?.target
        ? task.target.slice(
            0,
            Math.max(task.target.lastIndexOf('/'), task.target.lastIndexOf('\\')) + 1,
          )
        : '';
  const completion =
    task?.status === 'success' && !loadError && !report && !transferring
      ? taskCompletion(task.action || initialAction || t('logs.res.task'), t)
      : undefined;
  const [stopRequested, setStopRequested] = useState(false);
  const cancelling = running && (task.cancelling || stopRequested);
  const headingText = fileOutput
    ? taskAction(fileAction, t) + ' #' + taskId
    : title
      ? t('tasks.detailTitle', { id: taskId, name: title })
      : `${t('apps.taskLogTitle')} #${taskId}`;

  return (
    <>
      <div
        className={
          embedded
            ? 'flex min-h-12 shrink-0 items-center gap-2.5 border-b border-border/80 bg-muted/25 px-5 py-2 sm:px-6'
            : 'flex min-h-16 shrink-0 items-center gap-2.5 border-b border-border/80 px-5 pr-14 sm:px-6'
        }
      >
        {onBack && (
          <Button size="sm" variant="outline" onClick={onBack} className="shrink-0">
            <ArrowLeft className="size-3.5" />
            {t('apps.back')}
          </Button>
        )}
        {embedded ? (
          <h3 className="min-w-0 truncate text-sm font-semibold">{headingText}</h3>
        ) : (
          <DialogTitle className="min-w-0 truncate text-base font-semibold">
            {headingText}
          </DialogTitle>
        )}
        {loadError ? (
          <Badge variant="secondary" className="shrink-0">
            {t('logs.taskUnknown')}
          </Badge>
        ) : task ? (
          <StatusBadge className="shrink-0" status={cancelling ? 'cancelling' : task.status} />
        ) : (
          <Spinner className="size-4 shrink-0" />
        )}
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-5 py-4 [scrollbar-gutter:stable] sm:px-6">
        <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
          {fileOutput ? (
            <span className="w-full break-all font-mono text-foreground">{task?.target}</span>
          ) : hasReport ? (
            <div className="flex min-w-0 flex-wrap gap-1.5">
              <Button
                size="sm"
                variant="filter"
                aria-pressed={!showLog}
                onClick={() => setShowLog(false)}
              >
                {t(
                  task?.maintenance
                    ? 'tableOps.report'
                    : imageReport
                      ? 'containers.updateReport'
                      : task?.backup_set === 'database'
                        ? 'jobs.dbReport'
                        : 'jobs.siteReport',
                )}
              </Button>
              <Button
                size="sm"
                variant="filter"
                aria-pressed={showLog}
                onClick={() => setShowLog(true)}
              >
                {t('tasks.log')}
              </Button>
            </div>
          ) : (
            <span className="font-medium text-foreground">{t('apps.output')}</span>
          )}
          {imageArchive?.sha256 && (
            <>
              <span className="inline-flex items-center gap-1">
                SHA-256 <CopyButton text={imageArchive.sha256} />
              </span>
              {task?.local_docker && imageArchive.kind === 'export' && (
                <DownloadButton
                  size="xs"
                  variant="outline"
                  source={{
                    path: imageArchive.path,
                    revision: imageArchive.revision,
                    size: imageArchive.bytes,
                  }}
                />
              )}
            </>
          )}
          {importDigest && (
            <span className="inline-flex items-center gap-1">
              {t('sqlImport.sha256')}
              <CopyButton text={importDigest} />
            </span>
          )}
          {projectUnit && (
            <Button size="xs" variant="link" asChild>
              <Link
                to={hostLogLink(projectUnit, task?.created_at, task?.finished_at)}
                onClick={onNavigate ?? onClose}
              >
                {t('logs.tab.host')} · {task?.target}
              </Link>
            </Button>
          )}
          {projectId && (
            <Button size="xs" variant="link" asChild>
              <Link
                to={'/system?' + new URLSearchParams({ tab: 'projects', project: projectId })}
                onClick={onNavigate ?? onClose}
              >
                {t('runtime.projectHosting')} · {task?.target}
              </Link>
            </Button>
          )}
          {task?.backup_record && (
            <Button size="xs" variant="link" asChild>
              <Link to={'/backups?record=' + task.backup_record} onClick={onNavigate ?? onClose}>
                {t('bk.history')} #{task.backup_record}
              </Link>
            </Button>
          )}
          {task?.created_at != null && (
            <span className="tabular-nums">
              {t('tasks.duration')} · <TaskDuration task={task} />
            </span>
          )}
          {running && !loadError && (task.progress != null || fileOutput) && (
            <div className="flex min-w-36 flex-1 items-center gap-2.5">
              <ProgressBar
                value={task.progress}
                max={100}
                className={fileOutput ? 'flex-1' : 'max-w-52 flex-1'}
                aria-label={title || t('tasks.running')}
              />
              {task.progress != null && (
                <span className="text-xs font-medium text-foreground tabular-nums">
                  {task.progress}%
                </span>
              )}
            </div>
          )}
          {!report && !transferring && task?.truncated && (
            <span className="text-xs">{t('logs.truncated')}</span>
          )}
        </div>
        {loadError && (
          <div
            role="alert"
            className="flex items-center justify-between gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive"
          >
            <span className="break-all">{loadError}</span>
            <Button variant="outline" size="sm" onClick={refresh} disabled={loading}>
              {t('common.refresh')}
            </Button>
          </div>
        )}
        {task?.recovery && !loadError && (
          <Alert
            variant={
              task.recovery === 'unconfirmed'
                ? 'destructive'
                : task.recovery === 'stopped'
                  ? 'warning'
                  : 'default'
            }
            role={task.recovery === 'unconfirmed' ? 'alert' : 'status'}
          >
            {task.recovery === 'restoring' && <Spinner />}
            <AlertDescription>
              {t(
                task.recovery === 'restoring'
                  ? 'apps.recoveryInProgress'
                  : task.recovery === 'restored'
                    ? 'apps.recoveryRestored'
                    : task.recovery === 'stopped'
                      ? 'apps.recoveryStopped'
                      : 'apps.recoveryUnconfirmed',
              )}
            </AlertDescription>
          </Alert>
        )}
        {diagnostic && (
          <Alert
            variant={diagnostic.variant}
            role={diagnostic.variant === 'destructive' ? 'alert' : 'status'}
            className="shrink-0 wrap-anywhere"
          >
            {diagnostic.variant === 'info' ? <Info /> : <WarningCircle />}
            <AlertDescription>
              <span className="font-medium">{diagnostic.title}</span>
              <span className="text-muted-foreground">{diagnostic.advice}</span>
            </AlertDescription>
          </Alert>
        )}
        {completion && (
          <Alert variant="success" role="status" className="shrink-0">
            <CheckCircle weight="fill" aria-hidden />
            <AlertDescription className="font-medium">{completion}</AlertDescription>
          </Alert>
        )}
        {transferring ? (
          task && (
            <Suspense fallback={<Spinner className="size-4" />}>
              <FileTransferReport
                output={task.output}
                status={task.status}
                truncated={task.truncated}
                action={task.action === 'files.move' ? 'move' : 'copy'}
                destination={destination}
                onQueued={onTransfer ?? ((next) => onOpen(next.task_id))}
                onRestore={onRestore}
              />
            </Suspense>
          )
        ) : fileOutput ? (
          <div className="rounded-lg border border-border/80 bg-muted/35 p-3.5 text-sm leading-6">
            <div className="whitespace-pre-wrap break-words tabular-nums">{displayed}</div>
            {digest && (
              <div className="mt-2.5 flex items-center gap-2 border-t border-border/70 pt-2.5">
                <div className="min-w-0 flex-1">
                  <span className="text-xs text-muted-foreground">SHA-256</span>
                  <div className="break-all font-mono text-xs select-all">{digest}</div>
                </div>
                <CopyButton text={digest} />
              </div>
            )}
          </div>
        ) : report && task?.maintenance ? (
          <MaintenanceReport items={task.maintenance} action={task.action} target={task.target} />
        ) : report && imageReport ? (
          <BatchImageReport result={imageReport} running={running} />
        ) : report ? (
          <BackupSetReport
            key={taskId}
            sql={task?.backup_set === 'database'}
            taskId={taskId}
            running={running}
            onOpen={onOpen}
            onNavigate={onNavigate ?? onClose}
          />
        ) : (
          <LogTerminalViewer
            fill
            mode="system"
            heightClass="h-auto flex-1"
            lines={lines}
            filename={'task-' + taskId + '.log'}
            size={size}
            loading={!task && !loadError}
            emptyText={t('tasks.noOutput')}
            follow={!!task && !endShown && !loadError}
          />
        )}
      </div>
      <div className="@container flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border/80 bg-muted/20 px-5 py-3 sm:px-6">
        {completion && (
          <div className="flex min-w-0 flex-1 items-center gap-1.5 text-sm font-medium text-success">
            <CheckCircle weight="fill" className="size-4 shrink-0" aria-hidden />
            <span className="truncate" title={completion}>
              {completion}
            </span>
            {task?.created_at != null && task.finished_at != null && (
              <span className="shrink-0 text-xs font-normal whitespace-nowrap text-muted-foreground tabular-nums">
                · <TaskDuration task={task} />
              </span>
            )}
          </div>
        )}
        <div className="order-first flex basis-full flex-wrap items-center justify-end gap-2 empty:hidden @xl:order-none @xl:basis-auto">
          {revision && task?.target && (
            <DownloadButton
              source={{ path: task.target, revision, name: task.target.slice(destination.length) }}
            />
          )}
          {destination && (task?.status === 'success' || (transferring && done)) && (
            <Button variant="outline" asChild>
              <Link
                to={
                  '/files?' +
                  new URLSearchParams({
                    path: producing && task?.target ? task.target : destination,
                  })
                }
                onClick={onNavigate ?? onClose}
              >
                {t('fs.fetchOpen')}
              </Link>
            </Button>
          )}
        </div>
        {running && !loadError && task.cancellable && !cancelling && (
          <CancelTask
            id={taskId}
            tableMaintenance={!!task.maintenance}
            action={task.action}
            remoteBatch={task.remote_batch}
            websiteBatch={task.website_batch}
            backupSet={task.backup_set}
            onChange={() => {
              setStopRequested(true);
              refresh();
            }}
          />
        )}
        <Button variant={running || revision ? 'outline' : 'default'} onClick={onClose}>
          {running ? t('apps.runInBackground') : t('common.close')}
        </Button>
      </div>
    </>
  );
}
