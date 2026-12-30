import { useEffect, useRef, useState } from 'react';
import { useTaskUpload } from '@/hooks/use-task-upload';
import { useI18n } from '@/hooks/use-i18n';
import { ApiRequestError, errorMessage } from '@/lib/api';
import { uploadError, type UploadReview } from '@/lib/tasks/upload';
import type { SubmittedTask } from '@/lib/tasks/status';

type ImagePlan = UploadReview & { retry_of?: number };

export function useImageUpload() {
  const { t } = useI18n();
  const transfer = useTaskUpload('/containers/images/load');
  const [file, setFile] = useState<File>();
  const [plan, setPlan] = useState<ImagePlan>();
  const [previous, setPrevious] = useState<SubmittedTask>();
  const [check, setCheck] = useState<'review' | 'discard'>();
  const checking = !!check;
  const [error, setError] = useState('');
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);

  function reset() {
    controller.current?.abort();
    controller.current = null;
    setFile(undefined);
    setError('');
    setPrevious(undefined);
    setPlan(undefined);
    setCheck(undefined);
    transfer.reset();
  }

  async function select(input: File) {
    reset();
    if (!input.size) {
      setError(t('fs.emptyFile'));
      return;
    }
    setFile(input);
    const current = new AbortController();
    controller.current = current;
    setCheck('review');
    try {
      const result = await transfer.review<ImagePlan>(
        { name: input.name, bytes: input.size },
        current.signal,
      );
      if (current.signal.aborted) return;
      if ('task_id' in result) setPrevious(result);
      else setPlan(result);
    } catch (e) {
      if (!current.signal.aborted) setError(errorMessage(e));
    } finally {
      if (controller.current === current) {
        controller.current = null;
        setCheck(undefined);
      }
    }
  }

  async function discard() {
    if (checking || !file) return;
    setCheck('discard');
    try {
      if (await transfer.discard()) await select(file);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setCheck(undefined);
    }
  }

  async function submit(sha256: string) {
    if (previous) return previous;
    if (!plan || !file || controller.current) return;
    const current = new AbortController();
    controller.current = current;
    setError('');
    try {
      return await transfer.send(
        plan,
        {
          name: file.name,
          bytes: file.size,
          confirm: 'image.load',
          retry_of: plan.retry_of,
          sha256,
        },
        file,
        current.signal,
      );
    } catch (e) {
      if (current.signal.aborted) return;
      if (e instanceof ApiRequestError && e.status === 404) {
        setPlan(undefined);
        setError(t('containers.imageExpired'));
      } else {
        setError(uploadError(e, t) ?? errorMessage(e));
      }
    } finally {
      controller.current = null;
    }
  }

  const label = checking
    ? t('common.loading')
    : previous
      ? t('containers.task') + ' #' + previous.task_id
      : transfer.uncertain
        ? t('fs.retrySubmission')
        : transfer.phase === 'finishing'
          ? t('fs.queuing')
          : transfer.phase
            ? t('fs.uploading')
            : plan?.retry_of
              ? t('containers.retryLoad')
              : transfer.pending && transfer.pending.offset < transfer.pending.size
                ? t('containers.resumeLoad')
                : file && !plan
                  ? t('common.refresh')
                  : t('containers.imageLoad');
  return {
    file,
    plan,
    previous,
    error,
    checking,
    discarding: check === 'discard',
    label,
    transfer,
    select,
    reset,
    discard,
    submit,
    pause: () => controller.current?.abort(),
  };
}
