import { createContext, useContext, useEffect, useEffectEvent, useRef } from 'react';
import { toast } from 'sonner';
import { useI18n } from '@/hooks/use-i18n';
import type { PendingUpload } from '@/lib/files/upload-chunks';
import { droppedFiles, inputFiles } from './folder-upload';
import type { UploadQueue } from './upload-queue';

export const UploadContext = createContext<UploadQueue | null>(null);

export function useUploadQueue() {
  const queue = useContext(UploadContext);
  if (!queue) throw new Error('Missing upload provider');
  return queue;
}

export function useFileUpload(
  directory: string,
  chunkBytes: number | undefined,
  refresh: () => void,
) {
  const { t } = useI18n();
  const queue = useUploadQueue();
  const uploadInputRef = useRef<HTMLInputElement>(null);
  const onChange = useEffectEvent((changed: Set<string>) => {
    if (changed.has(directory)) refresh();
  });
  useEffect(() => queue.onFilesChanged((paths) => onChange(paths)), [queue]);

  function choose(folder: boolean) {
    const input = uploadInputRef.current;
    if (!input) return;
    input.webkitdirectory = folder;
    input.click();
  }
  function uploadFiles(files: FileList) {
    const tree = inputFiles(files);
    if (uploadInputRef.current) uploadInputRef.current.value = '';
    void queue.pick(directory, chunkBytes, tree);
  }
  function uploadTransfer(data: DataTransfer) {
    void queue.pick(directory, chunkBytes, droppedFiles(data));
  }
  function resumeFile(ticket: PendingUpload, file: File) {
    if ((ticket.source ?? ticket.name) !== file.name || ticket.size !== file.size) {
      toast.error(t('fs.uploadMismatch'));
      return;
    }
    void queue.pick(directory, chunkBytes, new Map([['', [file]]]), ticket);
  }
  return { uploadInputRef, choose, uploadFiles, uploadTransfer, resumeFile };
}
