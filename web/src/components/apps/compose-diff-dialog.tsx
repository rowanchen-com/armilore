import { useMemo } from 'react';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useI18n } from '@/hooks/use-i18n';
import { computeLineDiff } from '@/lib/app-catalog';
import { cn } from '@/lib/utils';

interface ComposeDiffDialogProps {
  open: boolean;
  original: string;
  modified: string;
  onClose: () => void;
}

export function ComposeDiffDialog({ open, original, modified, onClose }: ComposeDiffDialogProps) {
  const { t } = useI18n();
  const lines = useMemo(
    () => (open ? computeLineDiff(original, modified) : []),
    [open, original, modified],
  );
  const hasChanges = lines.some((l) => l.kind !== 'same');

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-[740px]">
        <DialogHeader>
          <DialogTitle>{t('apps.composeDiffTitle')}</DialogTitle>
        </DialogHeader>

        {!hasChanges ? (
          <div className="rounded-[8px] border border-border bg-muted/40 py-10 text-center text-sm text-muted-foreground">
            {t('apps.composeNoDiff')}
          </div>
        ) : (
          <div className="max-h-[60vh] overflow-auto rounded-[8px] border border-border bg-muted/35 font-mono text-xs leading-relaxed">
            {lines.map((line, idx) => (
              <div
                key={idx}
                className={cn(
                  'flex gap-2 px-3 py-0.5 whitespace-pre-wrap',
                  line.kind === 'add' && 'bg-success/14 text-success',
                  line.kind === 'del' && 'bg-destructive/14 text-destructive',
                  line.kind === 'same' && 'text-subtle-foreground',
                )}
              >
                <span className="w-3 shrink-0 select-none">
                  {line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' '}
                </span>
                <span className="min-w-0 flex-1 break-all">{line.text || ' '}</span>
              </div>
            ))}
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t('common.close')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
