import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { toast } from 'sonner';

import { useAuth } from '@/hooks/use-auth';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import type { AppAction, InstalledAppInstance } from '@/lib/apps/types';
import { claimTaskNotice } from '@/lib/tasks/activity';
import { waitForTaskWithOutput, taskFailure, type TaskSnapshot } from '@/lib/tasks/status';

function running(id: number): TaskSnapshot {
  return { id, status: 'running', output: '' };
}

export type CapabilityAction =
  | { action: 'modules-apply'; modules: string[] }
  | { action: 'extensions-apply'; install: string[]; remove: string[] }
  | { action: 'extension-install' | 'extension-uninstall'; extension: string };

function queueInstanceAction(installId: number, action: string, params?: Record<string, string>) {
  return api.post<{ id: number }>('/apps/installed/' + installId + '/operate', {
    action,
    params: params && Object.keys(params).length ? params : undefined,
  });
}

export function useInstanceAction(
  instance: InstalledAppInstance,
  onUpdated: () => Promise<void> | void,
  onSuccess: (action: string) => void,
) {
  const { t } = useI18n();
  const { isAdmin } = useAuth();
  const [task, setTask] = useState<TaskSnapshot>();
  const [runningActionId, setRunningActionId] = useState<string | null>(null);
  const active = useRef(true);
  const pending = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const submitting = runningActionId !== null && !task;
  const serverId = instance.running_task_id;
  // A list refresh can drop running_task_id before the last log response.
  // Keep the subscription until we receive the final state from /tasks/:id.
  const following = task && (task.status === 'running' || task.retrying);
  const finished = !!task && task.id === serverId && task.status !== 'unknown' && !following;
  const resumeId =
    isAdmin && runningActionId === null && !finished
      ? (serverId ?? (following ? task.id : null))
      : null;
  const busy = runningActionId !== null || (!!serverId && !finished) || !!following;

  async function refresh() {
    try {
      await onUpdated();
    } catch (err) {
      if (active.current) toast.error(errorMessage(err));
    }
  }

  // Reattach when the operator reopens a busy instance. Do not replay the
  // initiating form's success handlers or submit the operation a second time.
  useRunningTask(resumeId, refresh, setTask);

  function run(act: AppAction, params?: Record<string, string>) {
    return runTask(
      act.id,
      async () => (await queueInstanceAction(instance.install_id, act.id, params)).id,
    );
  }

  function runCapability(change: CapabilityAction) {
    const root = '/apps/installed/' + instance.install_id;
    const extensionTask = async (operation: 'install' | 'uninstall', extension: string) =>
      (await api.post<{ task_id: number }>(root + '/extensions/' + operation, { extension }))
        .task_id;
    if (change.action === 'extensions-apply') {
      return runTask(change.action, [
        ...change.install.map((name) => () => extensionTask('install', name)),
        ...change.remove.map((name) => () => extensionTask('uninstall', name)),
      ]);
    }
    return runTask(change.action, async () => {
      const { task_id } =
        change.action === 'modules-apply'
          ? await api.post<{ task_id: number }>(root + '/modules', { modules: change.modules })
          : {
              task_id: await extensionTask(
                change.action === 'extension-install' ? 'install' : 'uninstall',
                change.extension,
              ),
            };
      return task_id;
    });
  }

  type Enqueue = () => Promise<number>;
  async function runTask(action: string, queue: Enqueue | Enqueue[]) {
    if (!isAdmin || pending.current || busy) return;
    pending.current = true;
    setRunningActionId(action);
    setTask(undefined);
    let queued = false;
    try {
      // The runner locks one instance per operation. Don't queue removals
      // until all requested installs have completed and been verified.
      for (const submit of Array.isArray(queue) ? queue : [queue]) {
        if (!active.current) return;
        const id = await submit();
        queued = true;
        if (!active.current) return;
        setTask(running(id));
        void refresh();
        const done = await waitForTaskWithOutput(id, () => !active.current, setTask);
        if (!done || !active.current) return;
        if (done.status !== 'success') {
          if (claimTaskNotice(done, 'inline')) toast.warning(taskFailure(done.status, t));
          return;
        }
        const notify = claimTaskNotice(done, 'inline');
        if (notify && (!Array.isArray(queue) || submit === queue.at(-1)))
          toast.success(t('apps.actionSuccess'));
      }
      onSuccess(action);
    } catch (error) {
      if (active.current) {
        if (queued)
          setTask(
            (prev) => prev && { ...prev, status: 'unknown', cancelling: false, retrying: false },
          );
        toast.error(errorMessage(error));
      }
    } finally {
      pending.current = false;
      if (active.current) setRunningActionId(null);
      if (queued && active.current) await refresh();
    }
  }
  return {
    run,
    runCapability,
    task: resumeId && task?.id !== resumeId ? running(resumeId) : task,
    dismissTask: () => setTask(undefined),
    runningActionId,
    submitting,
    busy,
  };
}

// Watch a task that was already in progress when the current view opened.
function useRunningTask(
  id: number | null | undefined,
  onSettled: () => void | Promise<void>,
  onSnapshot?: (snapshot: TaskSnapshot) => void,
) {
  const update = useEffectEvent((snapshot: TaskSnapshot) => onSnapshot?.(snapshot));
  const settle = useEffectEvent(onSettled);
  useEffect(() => {
    if (!id) return;
    let closed = false;
    async function watch(taskId: number) {
      try {
        await waitForTaskWithOutput(
          taskId,
          () => closed,
          (snapshot) => update(snapshot),
        );
      } catch (err) {
        if (closed) return;
        update({ ...running(taskId), status: 'unknown' });
        toast.error(errorMessage(err));
      }
      if (!closed) await settle();
    }
    void watch(id).catch((err: unknown) => {
      if (!closed) toast.error(errorMessage(err));
    });
    return () => {
      closed = true;
    };
  }, [id]);
}
