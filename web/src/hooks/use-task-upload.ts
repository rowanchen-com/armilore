import { useState, useRef } from 'react';
import { useConfirm } from '@/hooks/use-confirm';
import { useI18n } from '@/hooks/use-i18n';
import { api, ApiRequestError } from '@/lib/api';
import {
  reviewUpload,
  uploadTask,
  uploads,
  type Attempt,
  type UploadReview,
} from '@/lib/tasks/upload';
import type { PendingUpload, TransferPhase } from '@/lib/files/upload-chunks';

export function useTaskUpload(endpoint: string, start = endpoint) {
  const { t } = useI18n();
  const confirm = useConfirm();
  const [sent, setSent] = useState(0);
  const [speed, setSpeed] = useState(0);
  const [phase, setPhase] = useState<TransferPhase>();
  const [paused, setPaused] = useState(false);
  const [pending, setPending] = useState<PendingUpload>();
  const [uncertain, setUncertain] = useState(false);
  const attempt = useRef<Attempt>({ verified: 0, finishing: false });

  function reset() {
    setPaused(false);
    setPending(undefined);
    setUncertain(false);
    setPhase(undefined);
    attempt.current = { verified: 0, finishing: false };
  }

  async function review<T extends UploadReview>(selection: unknown, signal: AbortSignal) {
    const plan = await reviewUpload<T>(endpoint, selection, attempt.current, signal, t);
    if (!('task_id' in plan)) setPending(plan.pending ?? undefined);
    return plan;
  }

  async function send(plan: UploadReview, request: unknown, file: File, signal: AbortSignal) {
    setSent(attempt.current.file === file ? attempt.current.verified : 0);
    setSpeed(0);
    setPaused(false);
    try {
      return await uploadTask(start, plan, request, attempt.current, file, t, {
        signal,
        phase(next) {
          if (next !== 'sending') setSpeed(0);
          setPhase(next);
        },
        pending: setPending,
        progress(bytes, rate) {
          setSent(bytes);
          if (rate !== undefined) setSpeed(rate);
        },
      });
    } catch (e) {
      if (signal.aborted) setPaused(true);
      setUncertain(attempt.current.finishing);
      if (attempt.current.finishing) throw new Error(t('fs.noTaskReceipt'));
      throw e;
    } finally {
      setPhase(undefined);
    }
  }

  async function discard() {
    if (
      !pending ||
      uncertain ||
      phase ||
      !(await confirm({
        title: t('fs.discardUpload'),
        description: t('fs.discardUploadHint', { name: pending.name }),
        confirmText: t('fs.discardParts'),
        destructive: true,
      }))
    )
      return false;
    try {
      await api.delete(uploads + '/' + pending.id, true);
    } catch (e) {
      if (!(e instanceof ApiRequestError && e.status === 404)) throw e;
    }
    reset();
    return true;
  }

  return { pending, uncertain, paused, sent, speed, phase, reset, review, send, discard };
}
