import { FloppyDisk as Save } from '@phosphor-icons/react';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/async-button';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { useConfirm } from '@/hooks/use-confirm';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import type { EditingFile } from './types';

export function FileEditorDialog({
  editing,
  initialContent,
  onChange,
  onClose,
  onSaved,
}: {
  editing: EditingFile | null;
  initialContent: string;
  onChange: (next: EditingFile) => void;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useI18n();
  const confirm = useConfirm();

  async function handleClose() {
    if (editing && editing.content !== initialContent) {
      const discard = await confirm({
        title: t('fs.discard'),
        confirmText: t('fs.discardConfirm'),
        destructive: true,
      });
      if (!discard) return;
    }
    onClose();
  }

  async function handleSave() {
    if (!editing) return;
    try {
      await api.post('/files/edit', {
        action: 'save',
        path: editing.path,
        content: editing.content,
        revision: editing.revision,
      });
      toast.success(t('common.save'));
      onClose();
      onSaved();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  return (
    <Dialog
      open={!!editing}
      onOpenChange={(o) => {
        if (!o) void handleClose();
      }}
    >
      <DialogContent className="max-w-[760px]">
        <DialogHeader>
          <DialogTitle className="font-mono text-base tabular-nums">{editing?.path}</DialogTitle>
        </DialogHeader>
        <Textarea
          value={editing?.content || ''}
          onChange={(e) => editing && onChange({ ...editing, content: e.target.value })}
          className="min-h-[380px] font-mono text-sm tabular-nums"
        />
        <DialogFooter>
          <Button variant="outline" onClick={() => void handleClose()}>
            {t('common.cancel')}
          </Button>
          <AsyncButton onClick={handleSave}>
            <Save />
            {t('common.save')}
          </AsyncButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
