import { TextDiff } from '@/components/common/text-diff';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useI18n } from '@/hooks/use-i18n';

interface ComposeDiffDialogProps {
  open: boolean;
  original: string;
  modified: string;
  onClose: () => void;
}

export function ComposeDiffDialog({ open, original, modified, onClose }: ComposeDiffDialogProps) {
  const { t } = useI18n();
  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-[740px]">
        <DialogHeader>
          <DialogTitle>{t('apps.composeDiffTitle')}</DialogTitle>
        </DialogHeader>

        {open && <TextDiff original={original} modified={modified} />}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t('common.close')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
