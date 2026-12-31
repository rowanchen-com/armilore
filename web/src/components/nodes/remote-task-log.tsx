import { useMemo, useState } from 'react';
import { ArrowLeft } from '@phosphor-icons/react';
import { StatusBadge } from '@/components/common/status-badge';
import { LogTerminalViewer } from '@/components/logs/log-terminal-viewer';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { useI18n } from '@/hooks/use-i18n';
import { useReport } from './use-agent-report';
import { taskAction, taskTarget } from '@/lib/tasks/actions';
import type { AgentTarget } from '@/lib/agent-target';
import type { RemoteTask } from './inventory-table';

type Output =
  | { available: false }
  | {
      available: true;
      status: string;
      output: string;
      before: number;
    };

export function RemoteTaskLogView({
  node,
  task,
  onBack,
  onClose,
}: {
  node: AgentTarget;
  task: RemoteTask;
  onBack?: () => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [cursors, setCursors] = useState<number[]>([]);
  const [follow, setFollow] = useState(true);
  const cursor = cursors.at(-1);
  const {
    data: result,
    loading,
    error: loadError,
    reload: refresh,
  } = useReport<Output>(node, 'tasks.log', { id: task.id, before: cursor }, (data) =>
    !cursor && follow && data?.available && data.status === 'running' ? 2000 : 0,
  );
  const live = !cursor && result?.available && result.status === 'running';
  const output = result?.available ? result.output : '';
  const bytes = useMemo(() => new TextEncoder().encode(output).length, [output]);
  const lines = useMemo(() => (output ? output.split('\n') : []), [output]);
  return (
    <>
      <div className="flex min-h-16 shrink-0 items-center gap-2.5 border-b border-border/80 px-5 pr-14 sm:px-6">
        {onBack && (
          <Button size="sm" variant="outline" onClick={onBack} className="shrink-0">
            <ArrowLeft className="size-3.5" />
            {t('apps.back')}
          </Button>
        )}
        <DialogTitle className="min-w-0 truncate text-base font-semibold">
          {node.name} · #{task.id} · {taskAction(task.action, t)} · {taskTarget(task, t)}
        </DialogTitle>
        {result?.available && <StatusBadge className="shrink-0" status={result.status} />}
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-5 py-4 sm:px-6">
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" onClick={refresh} disabled={loading}>
            {t('common.refresh')}
          </Button>
          {result?.available && !live && result.before > 0 && (
            <Button
              size="sm"
              variant="outline"
              disabled={loading}
              onClick={() => setCursors((pages) => [...pages, result.before])}
            >
              {t('agx.older')}
            </Button>
          )}
          {cursor !== undefined && (
            <Button
              size="sm"
              variant="outline"
              disabled={loading}
              onClick={() => setCursors((pages) => pages.slice(0, -1))}
            >
              {t('agx.newer')}
            </Button>
          )}
        </div>
        {loadError ? (
          <p role="alert" className="text-sm text-destructive wrap-anywhere">
            {loadError}
          </p>
        ) : result?.available === false ? (
          <p className="text-sm text-muted-foreground">{t('agx.panelMissing')}</p>
        ) : (
          <LogTerminalViewer
            key={cursor ?? 'tail'}
            fill
            mode="system"
            heightClass="h-auto flex-1"
            lines={lines}
            filename={`node-${node.id}-task-${task.id}-${cursor ?? 'tail'}.log`}
            size={bytes}
            loading={!result}
            emptyText={t('tasks.noOutput')}
            follow={live && follow}
            onFollowChange={live ? setFollow : undefined}
            pagePosition={!live && follow ? 'bottom' : undefined}
          />
        )}
      </div>
      <div className="flex shrink-0 items-center justify-end gap-2 border-t border-border/80 bg-muted/20 px-5 py-3 sm:px-6">
        <Button variant="outline" onClick={onClose}>
          {t('common.close')}
        </Button>
      </div>
    </>
  );
}

// Never feed a node's task ID into the controller's log, cancel or retry endpoints.
export function RemoteTaskLog({
  node,
  task,
  onClose,
}: {
  node: AgentTarget;
  task: RemoteTask;
  onClose: () => void;
}) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent drawer scrollable={false} className="max-w-4xl" aria-describedby={undefined}>
        <RemoteTaskLogView node={node} task={task} onClose={onClose} />
      </DialogContent>
    </Dialog>
  );
}
