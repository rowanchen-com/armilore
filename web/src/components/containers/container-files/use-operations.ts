import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useConfirm } from '@/hooks/use-confirm';
import { useI18n } from '@/hooks/use-i18n';
import { errorMessage } from '@/lib/api';
import type { ContainerEntry } from '@/lib/docker/files';
import type { Client, Directory } from './use-directory';

type Batch =
  | { kind: 'upload'; items: File[] }
  | { kind: 'remove'; items: ContainerEntry[] }
  | { kind: 'download'; items: ContainerEntry[] };
type Progress = {
  kind: Batch['kind'];
  name: string;
  position: number;
  count: number;
  bytes: number;
  size: number;
};
type Report = {
  directory: string;
  done: number;
  errors: { path: string; error: string }[];
  cancelled: boolean;
  retry: Batch;
};

export function useOperations(client: Client, directory: Directory, containerName: string) {
  const { t } = useI18n();
  const confirm = useConfirm();
  const current = useRef<AbortController | null>(null);
  const [progress, setProgress] = useState<Progress>();
  const [report, setReport] = useState<Report>();
  useEffect(
    () => () => {
      current.current?.abort();
      current.current = null;
    },
    [],
  );

  async function authorize(batch: Batch) {
    const title = [containerName, directory.path].join(' · ');
    if (batch.kind === 'remove') {
      if (batch.items.some((entry) => entry.protected || entry.kind === 'other')) return false;
      const mounted = batch.items.some((entry) => entry.mounted);
      return confirm({
        title:
          batch.items.length === 1
            ? t('fs.deleteTitle', { name: batch.items[0].name })
            : t('fsx.batchDelete'),
        description: [
          title,
          t('containers.filesDelete', { count: batch.items.length }),
          mounted ? t('containers.filesMounted') : '',
          ...batch.items.map((item) => item.path),
        ]
          .filter(Boolean)
          .join('\n'),
        typeToConfirm:
          batch.items.length > 1 || mounted || batch.items[0].kind === 'dir'
            ? containerName
            : undefined,
        destructive: true,
        confirmText: t('common.delete'),
      });
    }
    if (batch.kind === 'upload' && directory.listing?.mounted)
      return confirm({
        title,
        description: t('containers.filesMounted') + '\n' + t('containers.filesUploadHint'),
        confirmText: t('fs.upload'),
      });
    return true;
  }

  async function run(batch: Batch) {
    if (current.current || directory.loading || !directory.listing || !batch.items.length) return;
    const controller = new AbortController();
    current.current = controller;
    const { signal } = controller;
    try {
      // A browser save picker needs the original download click's user activation.
      if (batch.kind !== 'download' && (!(await authorize(batch)) || signal.aborted)) return;
      setReport(undefined);
      const errors: Report['errors'] = [];
      const pending = new Set<number>();
      let done = 0;
      for (let i = 0; i < batch.items.length; i++) {
        if (signal.aborted) {
          pending.add(i);
          continue;
        }
        const item = batch.items[i];
        const update = (bytes: number) => {
          if (!signal.aborted)
            setProgress({
              kind: batch.kind,
              name: item.name,
              position: i + 1,
              count: batch.items.length,
              bytes,
              size: item.size,
            });
        };
        update(0);
        try {
          switch (batch.kind) {
            case 'upload':
              await client.upload(directory.path, batch.items[i], signal, update);
              break;
            case 'download':
              await client.download(batch.items[i], signal, update);
              break;
            case 'remove':
              await client.remove(batch.items[i]);
              break;
          }
          done++;
        } catch (err) {
          pending.add(i);
          if (err instanceof DOMException && err.name === 'AbortError') controller.abort();
          if (!signal.aborted) errors.push({ path: item.name, error: errorMessage(err) });
        }
      }
      if (current.current !== controller) return;
      if (batch.kind !== 'download') directory.refresh();
      if (!pending.size) {
        toast.success(t('common.success'));
        return;
      }
      const retry: Batch =
        batch.kind === 'upload'
          ? { kind: 'upload', items: batch.items.filter((_, i) => pending.has(i)) }
          : { kind: batch.kind, items: batch.items.filter((_, i) => pending.has(i)) };
      setReport({ directory: directory.path, done, errors, cancelled: signal.aborted, retry });
    } finally {
      if (current.current === controller) {
        current.current = null;
        setProgress(undefined);
      }
    }
  }

  return {
    busy: !!progress,
    progress,
    cancel: () => current.current?.abort(),
    upload: (files: File[]) => void run({ kind: 'upload', items: files }),
    download: (item: ContainerEntry) => void run({ kind: 'download', items: [item] }),
    remove: (items: ContainerEntry[]) => void run({ kind: 'remove', items }),
    report: report?.directory === directory.path ? report : undefined,
    dismiss: () => setReport(undefined),
    retry:
      report && !directory.loading && report.directory === directory.path
        ? () => void run(report.retry)
        : undefined,
  };
}
