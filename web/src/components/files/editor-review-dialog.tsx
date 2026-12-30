import { FileDiff } from './file-diff';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useI18n } from '@/hooks/use-i18n';
import type { EditingFile } from './types';

export type EditorReview = 'close' | { server: EditingFile; draft: string };

export function EditorReviewDialog({
  review,
  path,
  onCancel,
  onDiscard,
  onSave,
  onResolve,
}: {
  review: EditorReview;
  path: string;
  onCancel: () => void;
  onDiscard: () => void;
  onSave: () => void;
  onResolve: (server: EditingFile, keepDraft: boolean) => void;
}) {
  const { t } = useI18n();
  const conflict = review !== 'close';
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      <DialogContent className={conflict ? 'max-w-4xl' : ''}>
        <DialogHeader>
          <DialogTitle>{t(conflict ? 'fs.serverChanged' : 'fs.saveBeforeClose')}</DialogTitle>
          <DialogDescription className="break-all font-mono text-xs">{path}</DialogDescription>
        </DialogHeader>
        {conflict && (
          <div className="space-y-2">
            <p className="text-sm">{t('fs.resolveHint')}</p>
            <FileDiff original={review.server.content} modified={review.draft} />
          </div>
        )}
        <DialogFooter className="flex-wrap">
          <Button variant="outline" onClick={onCancel}>
            {t('common.cancel')}
          </Button>
          {conflict ? (
            <>
              <Button variant="outline" onClick={() => onResolve(review.server, false)}>
                {t('fs.loadLatest')}
              </Button>
              <Button onClick={() => onResolve(review.server, true)}>{t('fs.keepDraft')}</Button>
            </>
          ) : (
            <>
              <Button variant="destructive" onClick={onDiscard}>
                {t('fs.discardConfirm')}
              </Button>
              <Button onClick={onSave}>{t('fs.saveClose')}</Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
