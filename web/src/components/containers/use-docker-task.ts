import { useEffect, useEffectEvent, useState, useRef } from 'react';
import { toast } from 'sonner';
import { waitForTaskWithOutput, type SubmittedTask } from '@/lib/tasks/status';
import { useI18n } from '@/hooks/use-i18n';
import { taskOutput } from '@/lib/tasks/output';
import type { Operation } from '@/lib/docker/forms';
import { api, apiRequest, errorMessage, ApiRequestError } from '@/lib/api';
import { agentCall, type AgentTarget } from '@/lib/agent-target';

import { claimTaskNotice, type TaskSummary } from '@/lib/tasks/activity';
import type { BatchResults } from './container-batch';
export type DockerTask = {
  action: string;
  target: string;
  cancelling?: boolean;
  cancellable?: boolean;
  retrying?: boolean;
  id: number;
  status: string;
  output?: string;
  progress?: number | null;
  batch?: BatchResults | null;
};

export interface DockerOperationProps {
  node?: AgentTarget;
  pending: boolean;
  submit: ReturnType<typeof useDockerTask>['submit'];
  close: () => void;
}

type SubmitOptions = {
  upload?: () => Promise<SubmittedTask | undefined>;
  onQueued?: (task: DockerTask) => void;
};
async function follow(
  initial: DockerTask,
  closed: () => boolean,
  update: (task: DockerTask) => void,
) {
  if (initial.status !== 'running') return initial;
  const done = await waitForTaskWithOutput(initial.id, closed, (snapshot) =>
    update({ ...initial, ...snapshot }),
  );
  if (done) return { ...initial, ...done };
}

export function useDockerTask(
  reload: (failed: string[]) => void,
  node?: AgentTarget,
  manage?: boolean,
) {
  const { t } = useI18n();
  const [task, setTask] = useState<DockerTask>();
  const [active, setActive] = useState<{
    action: string;
    ids: Set<string>;
    rows?: Map<string, string>;
  }>();
  const reservations = useRef(new Map<string, string>());
  const mounted = useRef(true);
  const request = useRef(0);
  const [lookup, checkActive] = useState(0);
  const owner = node ? 'node:' + node.id + ':docker' : 'docker';
  const onSettled = useEffectEvent(reload);
  const local = !node;
  function reserve(action: string, target: string, targets?: unknown) {
    const ids = Array.isArray(targets)
      ? targets.filter((id): id is string => typeof id === 'string')
      : [target];
    const scoped =
      local &&
      ['start', 'stop', 'restart', 'pause', 'unpause', 'kill', 'container.remove'].includes(action);
    const key = scoped ? target : '';
    const jobs = reservations.current;
    if (jobs.has('') || jobs.has(key) || (!scoped && jobs.size)) return;
    jobs.set(key, action);
    function sync() {
      if (!jobs.size) {
        setActive(undefined);
        return;
      }
      setActive(
        scoped
          ? { action, ids: new Set(jobs.keys()), rows: new Map(jobs) }
          : { action, ids: new Set(ids) },
      );
    }
    sync();
    return () => {
      jobs.delete(key);
      sync();
    };
  }
  const reserveResumed = useEffectEvent(reserve);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // The controller's task ledger is authoritative even if the browser lost
  // the response to the POST. Never repeat the mutation to recover its ID.
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const generation = request.current;
    async function resume() {
      const rows = await apiRequest<TaskSummary[]>('/tasks?view=summary&watch=%5B%5D', {
        signal,
        silent: true,
      });
      if (signal.aborted || generation !== request.current) return;
      await Promise.all(
        rows
          .filter((item) => item.package === owner && item.status === 'running')
          .map(async (row) => {
            const release = reserveResumed(row.action, row.target);
            if (!release) return;
            setTask(row);
            try {
              await follow(
                row,
                () => signal.aborted,
                (next) => setTask((prev) => (prev?.id === row.id ? next : prev)),
              );
            } catch (err) {
              if (!signal.aborted)
                setTask((prev) =>
                  prev?.id === row.id
                    ? { ...row, status: 'unknown', output: errorMessage(err) }
                    : prev,
                );
            } finally {
              release();
              if (!signal.aborted) onSettled([]);
            }
          }),
      );
    }
    void resume().catch((err: unknown) => {
      if (!signal.aborted && generation === request.current) toast.warning(errorMessage(err));
    });
    return () => controller.abort();
  }, [owner, lookup]);

  async function submit(req: Operation, { upload, onQueued }: SubmitOptions = {}) {
    const release = reserve(req.action, req.target, req.targets);
    if (!release) {
      toast.info(t('apps.status.busy'));
      return false;
    }
    request.current++;
    setTask(undefined);
    let queued: DockerTask | undefined;
    let failed: string[] = [];
    try {
      if (upload && (node || req.action !== 'image.load')) throw new Error(t('agx.localOnly'));
      const compose = req.action.startsWith('compose.');
      if (node && !compose && !manage) {
        if (!['start', 'stop', 'restart'].includes(req.action)) throw new Error(t('agx.localOnly'));
        await agentCall(node, 'docker.action', { action: req.action, target: req.target }, false);
        toast.success(node.name + ' · ' + t('common.success'));
        return true;
      }
      if (upload) {
        const accepted = await upload();
        if (!accepted) return false;
        if (accepted.replayed) toast.info(t('jobs.existing') + ' #' + accepted.task_id);
        queued = {
          id: accepted.task_id,
          status: 'running',
          target: req.target,
          action: req.action,
        };
      } else {
        queued = node
          ? await agentCall<DockerTask>(
              node,
              compose ? 'docker.compose' : 'docker.manage',
              req,
              false,
            )
          : await api.post<DockerTask>('/containers/action', req);
      }
      queued = { ...queued, action: req.action, target: queued.target || req.target };
      setTask(queued);
      onQueued?.(queued);
      const state = await follow(
        queued,
        () => !mounted.current,
        (next) => setTask((prev) => (prev?.id === next.id ? next : prev)),
      );
      if (!state || !mounted.current) return false;
      if (state.status !== 'success') {
        if (req.action.startsWith('batch.') && state.batch) {
          failed = state.batch.failed.map((item) => item.id);
        }
        if (!claimTaskNotice(state, 'inline')) return false;
        if (state.status === 'partial')
          toast.warning(
            req.action === 'container.commit' ? t('containers.commitPartial') : t('status.partial'),
          );
        else if (state.status === 'cancelled') toast.info(t('status.cancelled'));
        else
          toast.error(
            state.batch?.unverified
              ? t('containers.unverified', { name: state.batch.unverified.id.slice(0, 12) })
              : state.batch?.failed.length
                ? t('common.failed') + ' · ' + state.batch.failed.length
                : taskOutput(state.output || '', t, req.action).slice(-512) || t('common.failed'),
          );
        return false;
      }
      if (claimTaskNotice(state, 'inline'))
        toast.success(req.target + ' · ' + t('apps.actionSuccess'));
      return true;
    } catch (err) {
      const msg = errorMessage(err);
      if (queued) setTask({ ...queued, status: 'unknown', output: msg });
      else if (mounted.current && (!(err instanceof ApiRequestError) || err.status >= 500)) {
        checkActive((n) => n + 1);
      }
      toast.error(msg);
      return false;
    } finally {
      release();
      if (mounted.current && (!upload || queued)) reload(failed);
    }
  }

  return { task, setTask, pending: !!active, active, submit };
}
