import { useEffect, useState } from 'react';
import { useI18n } from '@/hooks/use-i18n';
import { FileDiff } from './file-diff';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Spinner } from '@/components/ui/spinner';
import { apiRequest, errorMessage } from '@/lib/api';
import { formatTimestamp } from '@/lib/format';
import { useRecoveryPage } from './use-recovery-page';
import { RecoveryPager } from './recovery-pager';

type Props = {
  path: string;
  current: string;
  onClose: () => void;
  onApply: (content: string) => void;
};

export function FileHistoryDialog({ path, current, onClose, onApply }: Props) {
  const { t } = useI18n();
  const [selected, setSelected] = useState('');
  const [revision, setRevision] = useState<{ id: string; content: string }>();
  const [failure, setFailure] = useState<{ id: string; message: string }>();
  const endpoint = '/files/history?path=' + encodeURIComponent(path);
  const view = useRecoveryPage(endpoint);
  const items = view.page?.entries;
  const id = items?.find((item) => item.id === selected)?.id ?? items?.[0]?.id;
  const error = view.error || (failure && failure.id === id ? failure.message : '');
  const snapshot = revision && revision.id === id ? revision.content : undefined;
  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    const { signal } = controller;
    void apiRequest<{ content: string }>(endpoint + '&id=' + encodeURIComponent(id), { signal })
      .then((result) => {
        if (!signal.aborted) {
          setRevision({ id, content: result.content });
          setFailure(undefined);
        }
      })
      .catch((err) => {
        if (!signal.aborted) setFailure({ id, message: errorMessage(err) });
      });
    return () => controller.abort();
  }, [endpoint, id]);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent drawer scrollable={false} className="max-w-4xl" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>{t('fs.history')}</DialogTitle>
          <p title={path} className="truncate font-mono text-xs text-muted-foreground">
            {path}
          </p>
        </DialogHeader>
        <DialogBody className="space-y-4">
          {items && items.length > 0 && (
            <div className="flex flex-wrap items-center gap-3 text-sm">
              <NativeSelect
                value={id}
                aria-label={t('fs.history')}
                onChange={(e) => {
                  setSelected(e.target.value);
                  setFailure(undefined);
                }}
              >
                {items.map((row) => (
                  <NativeSelectOption key={row.id} value={row.id}>
                    {formatTimestamp(row.time)} · {row.id.slice(0, 8)}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
              <RecoveryPager view={view} />
              <span className="text-muted-foreground">{t('fs.historyGuide')}</span>
            </div>
          )}
          {error ? (
            <p className="text-sm text-destructive" role="alert">
              {error}
            </p>
          ) : items?.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">{t('fs.noVersions')}</p>
          ) : snapshot === undefined ? (
            <Spinner className="mx-auto my-10 size-5" />
          ) : (
            <FileDiff original={current} modified={snapshot} />
          )}
        </DialogBody>
        <DialogFooter>
          {error && (
            <Button variant="outline" onClick={view.refresh}>
              {t('common.refresh')}
            </Button>
          )}
          <Button variant="outline" onClick={onClose}>
            {t('common.close')}
          </Button>
          <Button
            disabled={!!error || snapshot === undefined || snapshot === current}
            onClick={() => {
              if (snapshot !== undefined) onApply(snapshot);
            }}
          >
            {t('fs.loadVersion')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
