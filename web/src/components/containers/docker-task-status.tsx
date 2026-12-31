import { archiveProgress, archiveReport, commitReport } from '@/lib/docker/image-archive';
import { isReplacementBatch, taskAction } from '@/lib/tasks/actions';
import { taskOutput } from '@/lib/tasks/output';
import type { DockerRow } from '@/lib/docker/resources';
import { formatBytes } from '@/lib/format';
import { DownloadButton } from '@/components/common/download-button';
import { useState } from 'react';
import { Link } from 'react-router';
import { useI18n } from '@/hooks/use-i18n';
import { CopyButton } from '@/components/common/copy-button';
import { Button } from '@/components/ui/button';
import { ProgressBar } from '@/components/ui/progress';
import { StatusBadge } from '@/components/common/status-badge';
import { CancelTask } from '@/components/tasks/task-actions';
import { TaskLogDialog } from '@/components/tasks/task-log-dialog';
import { ContainerBatchReport } from './container-batch';
import { ImageTransfer } from './image-transfer';
import type { DockerTask } from './use-docker-task';

export function DockerTaskStatus({
  task,
  nodeName,
  rows,
  select,
  inspectImage,
  saveImage,
  tagImage,
  dismiss,
}: {
  task: DockerTask;
  nodeName?: string;
  rows: DockerRow[];
  select?: (ids: string[]) => void;
  inspectImage?: (id: string, name: string) => void;
  saveImage?: (reference: string, revision: string) => void;
  tagImage?: (id: string) => void;
  dismiss: () => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const hasReport =
    task.batch &&
    (task.batch.succeeded > 0 ||
      task.batch.failed.length > 0 ||
      task.batch.pending?.length ||
      task.batch.unverified ||
      Object.keys(task.batch.updates ?? {}).length > 0);
  const running = task.status === 'running' || !!task.retrying;
  const committing = task.action === 'container.commit';
  const committed = committing ? commitReport(task.output) : undefined;
  const replacement = [
    'container.replace',
    'container.finish',
    'container.rollback',
    'volume.switch',
  ].includes(task.action);
  const archive =
    task.status === 'success' && (task.action === 'image.load' || task.action === 'image.save')
      ? archiveReport(task.output)
      : undefined;
  const transfer = task.action === 'image.pull' || task.action === 'image.push';
  const batch = task.action.startsWith('batch.');
  const label = [
    nodeName,
    taskAction(task.action, t),
    batch ? t('containers.containers') : task.target,
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2 border-y bg-muted/40 px-card py-2 text-xs">
      <Button variant="link" size="xs" className="tabular-nums" asChild>
        <Link to="/tasks" title={t('nav.tasks')}>
          {t('containers.task')} #{task.id}
        </Link>
      </Button>
      <span className="max-w-full truncate font-medium" title={label}>
        {label}
      </span>
      {running &&
        (replacement ||
          ['compose.apply', 'compose.rollout', 'compose.recover'].includes(task.action)) &&
        task.output && (
          <span className="text-muted-foreground">
            {replacement
              ? taskOutput(task.output, t).split('\n').at(-1)
              : taskAction(task.output, t)}
          </span>
        )}
      {task.status === 'unknown' ? (
        <span role="status">{t('logs.taskUnknown')}</span>
      ) : (
        <StatusBadge status={task.cancelling ? 'cancelling' : task.status} />
      )}
      {running && task.progress != null && (
        <div className="flex items-center gap-2">
          <ProgressBar
            className="w-24"
            value={task.progress}
            max={100}
            aria-label={label}
          />
          <span className="font-medium tabular-nums">{task.progress}%</span>
        </div>
      )}
      <div className="ml-auto flex flex-wrap items-center gap-2">
        {running && task.cancellable && !task.cancelling && (
          <CancelTask
            id={task.id}
            remoteBatch={(!!nodeName && batch) || isReplacementBatch(task.action)}
          />
        )}
        <Button variant="outline" size="xs" onClick={() => setOpen(true)}>
          {t(
            isReplacementBatch(task.action) && hasReport ? 'containers.updateReport' : 'tasks.log',
          )}
        </Button>
        {!running && (
          <Button variant="ghost" size="xs" onClick={dismiss}>
            {t('common.close')}
          </Button>
        )}
      </div>
      {running &&
        task.output &&
        ['image.save', 'image.load', 'volume.backup', 'volume.restore'].includes(task.action) && (
          <span role="status" className="tabular-nums">
            {archiveProgress(task.output, t)}
          </span>
        )}
      {running && transfer && <ImageTransfer output={task.output} />}
      {hasReport && task.batch && (
        <ContainerBatchReport
          result={task.batch}
          rows={rows}
          select={batch && !running ? select : undefined}
        />
      )}
      {archive && (
        <div className="flex min-w-0 w-full flex-wrap items-center gap-2">
          {archive.kind === 'export' && (
            <>
              <code className="max-w-full truncate" title={archive.path}>
                {archive.path}
              </code>
              <CopyButton text={archive.path} size="icon-xs" variant="ghost" />
              {!nodeName && (
                <DownloadButton
                  variant="outline"
                  size="xs"
                  source={{ path: archive.path, revision: archive.revision, size: archive.bytes }}
                />
              )}
            </>
          )}
          <span className="tabular-nums">{formatBytes(archive.bytes)}</span>
          {archive.sha256 && (
            <span className="inline-flex items-center gap-1 font-mono" title={archive.sha256}>
              SHA-256 {archive.sha256.slice(0, 12)}…
              <CopyButton text={archive.sha256} size="icon-xs" variant="ghost" />
            </span>
          )}
          {archive.kind === 'import' && (
            <>
              {archive.verified && <span>{t('fs.digestMatches')}</span>}
              {archive.images.length ? (
                <div className="w-full min-w-0">
                  <p className="mb-1 font-medium">
                    {t('containers.imageLoaded')} · {archive.images.length}
                  </p>
                  <ul className="max-h-32 overflow-y-auto">
                    {archive.images.map((name) => (
                      <li key={name} className="flex min-w-0 items-center gap-1">
                        <code className="truncate" title={name}>
                          {name}
                        </code>
                        <CopyButton text={name} size="icon-xs" variant="ghost" />
                      </li>
                    ))}
                  </ul>
                </div>
              ) : (
                <pre className="max-h-24 max-w-full overflow-auto whitespace-pre-wrap break-all">
                  {archive.output}
                </pre>
              )}
              {archive.warnings && (
                <p className="w-full break-all whitespace-pre-wrap">{archive.warnings}</p>
              )}
              {archive.truncated && <p className="w-full">{t('containers.imageResultCut')}</p>}
            </>
          )}
        </div>
      )}
      {committed && (
        <div className="flex w-full min-w-0 flex-wrap items-center gap-2">
          {inspectImage ? (
            <Button
              type="button"
              variant="link"
              size="xs"
              className="font-mono"
              title={committed.id}
              onClick={() =>
                inspectImage(
                  committed.id,
                  committed.tagged ? committed.tag : committed.id.slice(0, 19),
                )
              }
            >
              {committed.id.slice(0, 19)}
            </Button>
          ) : (
            <code className="min-w-0 truncate" title={committed.id}>
              {committed.id.slice(0, 19)}
            </code>
          )}
          <CopyButton text={committed.id} size="icon-xs" variant="ghost" />
          {committed.tagged ? (
            <code className="min-w-0 truncate" title={committed.tag}>
              {committed.tag}
            </code>
          ) : (
            <span>{t('containers.commitUntagged')}</span>
          )}
          {committed.archive ? (
            <>
              <code className="min-w-0 truncate" title={committed.archive}>
                {committed.archive}
              </code>
              <CopyButton text={committed.archive} size="icon-xs" variant="ghost" />
              {committed.archive_sha256 && (
                <span className="inline-flex items-center gap-1">
                  SHA-256{' '}
                  <CopyButton text={committed.archive_sha256} size="icon-xs" variant="ghost" />
                </span>
              )}
              {!nodeName && committed.archive.startsWith('/') && (
                <DownloadButton
                  variant="outline"
                  size="xs"
                  source={{
                    path: committed.archive,
                    revision: committed.archive_revision,
                    size: committed.archive_bytes,
                  }}
                />
              )}
            </>
          ) : committed.tagged ? (
            saveImage && (
              <Button
                size="xs"
                variant="outline"
                onClick={() => saveImage(committed.tag, committed.id)}
              >
                {t('containers.imageSave')}
              </Button>
            )
          ) : (
            tagImage && (
              <Button size="xs" variant="outline" onClick={() => tagImage(committed.id)}>
                {taskAction('image.tag', t)}
              </Button>
            )
          )}
          {committed.error && (
            <p role="alert" className="w-full break-words text-destructive">
              {committed.error}
            </p>
          )}
        </div>
      )}
      {task.output &&
        !committed &&
        !archive &&
        (!running || task.action === 'image.build' || committing) &&
        !hasReport && (
          <pre className="max-h-28 w-full overflow-auto rounded-md border border-border/70 bg-card/80 px-2.5 py-2 font-mono text-xs break-all whitespace-pre-wrap text-muted-foreground">
            {running && !committing
              ? task.output.split('\n').slice(-5).join('\n')
              : taskOutput(task.output, t, task.action)}
          </pre>
        )}
      <TaskLogDialog taskId={open ? task.id : null} title={label} onClose={() => setOpen(false)} />
    </div>
  );
}
