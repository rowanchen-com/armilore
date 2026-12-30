import { useEffect, useState, type ReactNode } from 'react';
import { UploadContext } from '@/components/files/use-file-upload';
import { UploadQueue } from '@/components/files/upload-queue';
import { useI18n } from '@/hooks/use-i18n';

export function UploadProvider({ account, children }: { account: string; children: ReactNode }) {
  const { t } = useI18n();
  const [queue] = useState(() => new UploadQueue(account, t));
  useEffect(() => queue.attach(), [queue]);
  useEffect(() => {
    queue.setTranslator(t);
  }, [queue, t]);
  return <UploadContext.Provider value={queue}>{children}</UploadContext.Provider>;
}
