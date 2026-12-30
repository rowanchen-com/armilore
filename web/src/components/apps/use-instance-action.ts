import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { toast } from 'sonner';

import { useAuth } from '@/hooks/use-auth';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import type { AppAction, InstalledAppInstance } from '@/lib/apps/types';
import { waitForTaskWithOutput, taskFailure, type TaskSnapshot } from '@/lib/tasks/status';

function running(id: number): TaskSnapshot {
  return { id, status: 'running', output: '' };
}

export function queueInstanceAction(
  installId: number,
  action: string,
  params?: Record<string, string>,
  revision?: string,
) {
  return api.post<{ id: number }>('/apps/installed/' + installId + '/operate', {
    action,
    archive_revision: revision,
    params: params && Object.keys(params).length ? params : undefined,
  });
}

export function useInstanceAction(
  instance: InstalledAppInstance,
  onUpdated: () => Promise<void> | void,
  onSuccess: (action: string) => void,
  onQueued?: () => void,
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

  async function run(act: AppAction, params?: Record<string, string>, revision?: string) {
    if (!isAdmin || pending.current || busy) return;
    pending.current = true;
    setRunningActionId(act.id);
    setTask(undefined);
    let queued = false;
    try {
      const { id } = await queueInstanceAction(instance.install_id, act.id, params, revision);
      queued = true;
      if (!active.current) return;
      setTask(running(id));
      if (onQueued) onQueued();
      else void refresh();
      const done = await waitForTaskWithOutput(id, () => !active.current, setTask);
      if (!done || !active.current) return;
      if (done.status === 'success') {
        toast.success(t('apps.actionSuccess'));
        onSuccess(act.id);
      } else toast.warning(taskFailure(done.status, t));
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
      if (queued && (active.current || onQueued)) await refresh();
    }
  }
  return {
    run,
    task: resumeId && task?.id !== resumeId ? running(resumeId) : task,
    dismissTask: () => setTask(undefined),
    runningActionId,
    submitting,
    busy,
  };
}

// Watch a task that was already in progress when the current view opened.
export function useRunningTask(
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
