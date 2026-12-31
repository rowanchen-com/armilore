import { useRef } from 'react';
import { AsyncButton } from '@/components/common/async-button';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useI18n } from '@/hooks/use-i18n';
import type { MessageKey } from '@/lib/i18n';
import { validFileName } from './file-name';
import type { FileEntry, NameAction } from './types';

const NAME_ACTION_LABELS: Record<NameAction, MessageKey> = {
  mkdir: 'fs.mkdir',
  create: 'fs.create',
  rename: 'fs.rename',
};

export function NameActionDialog({
  open,
  mode,
  original,
  value,
  onChange,
  onClose,
  onSubmit,
}: {
  open: boolean;
  mode: NameAction;
  original?: FileEntry;
  value: string;
  onChange: (next: string) => void;
  onClose: () => void;
  onSubmit: () => Promise<void>;
}) {
  const { t } = useI18n();
  const submit = useRef<HTMLButtonElement>(null);
  const name = value.trim();
  const invalid = !!value && !validFileName(name);
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t(NAME_ACTION_LABELS[mode])}</DialogTitle>
        </DialogHeader>
        <Input
          value={value}
          aria-invalid={invalid}
          aria-describedby={invalid ? 'file-name-error' : undefined}
          onChange={(e) => onChange(e.target.value)}
          placeholder={t('fs.namePlaceholder')}
          autoFocus
          onFocus={(e) => {
            if (mode === 'rename') {
              const ext = original?.is_dir ? -1 : value.lastIndexOf('.');
              e.currentTarget.setSelectionRange(0, ext > 0 ? ext : value.length);
            }
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing && !e.repeat) {
              e.preventDefault();
              submit.current?.click();
            }
          }}
        />
        {invalid && (
          <p id="file-name-error" role="alert" className="text-sm text-destructive">
            {t('fs.invalid')}
          </p>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <AsyncButton
            ref={submit}
            disabled={!name || invalid || (mode === 'rename' && name === original?.name)}
            onClick={onSubmit}
          >
            {t('common.confirm')}
          </AsyncButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
