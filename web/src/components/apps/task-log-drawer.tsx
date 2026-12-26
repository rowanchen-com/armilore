import { useEffect, useRef, useState } from 'react';
import { CheckCircle as CheckCircle2, XCircle } from '@phosphor-icons/react';

import { CopyButton } from '@/components/copy-button';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Sheet, SheetBody, SheetContent, SheetFooter, SheetHeader } from '@/components/ui/sheet';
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
  const [status, setStatus] = useState<'running' | 'success' | 'failed' | 'unknown'>('running');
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
        setStatus(next);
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
    <Sheet open onOpenChange={(open) => !open && onClose()}>
      <SheetContent size="lg">
        <SheetHeader
          backLabel={t('apps.back')}
          title={title ? `${title} · #${taskId}` : `${t('apps.taskLogTitle')} #${taskId}`}
          onBack={onClose}
          extra={
            status === 'running' ? (
              <Badge
                variant="secondary"
                className="gap-1.5 rounded-full bg-card px-2.5 text-foreground"
              >
                <Spinner className="size-3 text-primary" />
                {t('apps.taskRunning')}
              </Badge>
            ) : status === 'unknown' ? (
              <Badge variant="secondary">{t('logs.taskUnknown')}</Badge>
            ) : status === 'success' ? (
              <Badge variant="success" dot={false} className="gap-1">
                <CheckCircle2 className="size-3 text-emerald-600 dark:text-emerald-400" />
                {t('apps.taskSuccess')}
              </Badge>
            ) : (
              <Badge variant="destructive" dot={false} className="gap-1">
                <XCircle className="size-3" />
                {t('apps.taskFailed')}
              </Badge>
            )
          }
        />

        <SheetBody className="flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-muted-foreground">{t('apps.output')}</span>
            {output && <CopyButton text={output} variant="outline" size="xs" showLabel />}
          </div>
          <pre
            ref={preRef}
            className="min-h-[340px] flex-1 overflow-auto rounded-[8px] border border-border bg-muted p-4 font-mono text-xs leading-relaxed whitespace-pre-wrap text-foreground tabular-nums"
          >
            {output || '...'}
          </pre>
        </SheetBody>

        <SheetFooter>
          <Button variant={status === 'running' ? 'outline' : 'default'} onClick={onClose}>
            {status === 'running' ? t('apps.runInBackground') : t('common.close')}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
