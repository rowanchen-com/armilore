import { useEffect, useRef, useState } from 'react';
import { StatusBadge } from '@/components/status-badge';

import { CopyButton } from '@/components/copy-button';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { Spinner } from '@/components/ui/spinner';
import { useI18n } from '@/hooks/use-i18n';
import { errorMessage } from '@/lib/api';
import { waitForTaskWithOutput } from '@/lib/app-catalog';

interface TaskLogDrawerProps {
  taskId: number | null;
  title?: string;
  onClose: () => void;
  onCompleted?: (outcome: 'success' | 'failed') => void;
}

export function TaskLogDrawer(props: TaskLogDrawerProps) {
  if (props.taskId === null) return null;
  return <TaskLogDrawerBody key={props.taskId} {...props} taskId={props.taskId} />;
}

function TaskLogDrawerBody({
  taskId,
  title,
  onClose,
  onCompleted,
}: Omit<TaskLogDrawerProps, 'taskId'> & { taskId: number }) {
  const { t } = useI18n();
  const [status, setStatus] = useState('running');
  const [output, setOutput] = useState('');
  const preRef = useRef<HTMLPreElement | null>(null);
  const completedRef = useRef(onCompleted);
  useEffect(() => {
    completedRef.current = onCompleted;
  }, [onCompleted]);

  useEffect(() => {
    let cancelled = false;
    void waitForTaskWithOutput(
      taskId,
      () => cancelled,
      (out) => {
        if (!cancelled) setOutput(out);
      },
    )
      .then((res) => {
        if (cancelled || res.outcome === 'cancelled') return;
        if (res.output) setOutput(res.output);
        if (res.outcome === 'timeout') {
          setStatus('unknown');
          return;
        }
        const next = res.outcome === 'success' ? 'success' : 'failed';
        setStatus(res.status ?? next);
        completedRef.current?.(next);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setStatus('unknown');
        setOutput((prev) => [prev, errorMessage(err)].filter(Boolean).join('\n'));
      });
    return () => {
      cancelled = true;
    };
  }, [taskId]);

  useEffect(() => {
    if (preRef.current) {
      preRef.current.scrollTop = preRef.current.scrollHeight;
    }
  }, [output]);

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        scrollable={false}
        aria-describedby={undefined}
        className="flex h-[min(80dvh,820px)] max-w-[1050px] flex-col p-0"
      >
        <div className="flex min-h-[60px] shrink-0 items-center gap-3 border-b pl-5 pr-14">
          <DialogTitle className="truncate">
            {title ? `${title} / #${taskId}` : `${t('apps.taskLogTitle')} #${taskId}`}
          </DialogTitle>
          {status === 'running' ? (
            <Badge
              variant="secondary"
              className="gap-1.5 rounded-full bg-card px-2.5 text-foreground"
            >
              <Spinner className="size-3 text-primary" />
              {t('apps.taskRunning')}
            </Badge>
          ) : status === 'unknown' ? (
            <Badge variant="secondary">{t('logs.taskUnknown')}</Badge>
          ) : (
            <StatusBadge status={status} />
          )}
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-3 p-4">
          <div className="flex items-center justify-between">
            <span className="text-sm font-medium text-muted-foreground">{t('apps.output')}</span>
            {output && <CopyButton text={output} variant="outline" size="default" showLabel />}
          </div>
          <pre
            ref={preRef}
            className="min-h-0 flex-1 [overflow-wrap:anywhere] overflow-auto rounded-[8px] border border-border bg-muted p-4 font-mono text-sm leading-relaxed whitespace-pre-wrap text-foreground tabular-nums"
          >
            {output || '...'}
          </pre>
        </div>

        <div className="flex shrink-0 justify-end gap-2 border-t px-5 py-3">
          <Button variant={status === 'running' ? 'outline' : 'default'} onClick={onClose}>
            {status === 'running' ? t('apps.runInBackground') : t('common.close')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
