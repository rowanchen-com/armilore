import {
  ClipboardText,
  Copy,
  FileArchive,
  LockKey,
  Scissors,
  Trash,
  X,
} from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/hooks/use-i18n';
import type { FileEntry, TransferAction } from './types';
import type { FileTransfer } from './use-transfer-plan';

interface Props {
  clipboard: FileTransfer | null;
  selected: FileEntry[];
  busy: boolean;
  onPaste: () => void;
  onClearClipboard: () => void;
  onPermissions?: (items: FileEntry[]) => void;
  onCompress: (items: FileEntry[]) => void;
  onMark: (action: TransferAction, items: FileEntry[]) => void;
  onTransfer: (action: TransferAction) => void;
  onRemove: (items: FileEntry[]) => void;
  onClearSelection: () => void;
}

export function FileSelectionBar({
  clipboard,
  selected,
  busy,
  onPaste,
  onClearClipboard,
  onPermissions,
  onCompress,
  onMark,
  onTransfer,
  onRemove,
  onClearSelection,
}: Props) {
  const { t } = useI18n();
  return (
    <>
      {clipboard && (
        <div
          className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/30 px-3 py-2 text-sm motion-safe:animate-in motion-safe:fade-in-0"
          role="status"
        >
          {clipboard.action === 'copy' ? (
            <Copy className="size-4" />
          ) : (
            <Scissors className="size-4" />
          )}
          <span>
            {t(clipboard.action === 'copy' ? 'fs.queuedCopy' : 'fs.queuedMove', {
              count: clipboard.items.length,
            })}
          </span>
          <span
            className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground"
            title={clipboard.from}
          >
            {clipboard.from}
          </span>
          <Button disabled={busy} size="xs" onClick={onPaste}>
            <ClipboardText />
            {t('fs.paste')}
          </Button>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={t('common.cancel')}
            onClick={onClearClipboard}
          >
            <X />
          </Button>
        </div>
      )}
      {selected.length > 0 && (
        <div
          className="flex items-center gap-2 overflow-x-auto rounded-lg border border-primary/30 bg-primary/5 px-3.5 py-2.5 text-sm [scrollbar-width:thin] [&>*]:shrink-0"
          inert={busy || undefined}
        >
          <span className="font-medium">{t('fsx.batchSelected', { count: selected.length })}</span>
          {onPermissions && (
            <Button size="sm" variant="outline" onClick={() => onPermissions(selected)}>
              <LockKey className="size-3.5" />
              {t('fsx.recursivePerms')}
            </Button>
          )}
          <Button size="sm" variant="outline" onClick={() => onCompress(selected)}>
            <FileArchive className="size-3.5" />
            {t('fs.compress')}
          </Button>
          <Button size="sm" variant="outline" onClick={() => onMark('copy', selected)}>
            <Copy className="size-3.5" />
            {t('common.copy')}
          </Button>
          <Button size="sm" variant="outline" onClick={() => onMark('move', selected)}>
            <Scissors className="size-3.5" />
            {t('fs.cut')}
          </Button>
          <Button size="sm" variant="outline" onClick={() => onTransfer('copy')}>
            {t('fs.copyTo')}
          </Button>
          <Button size="sm" variant="outline" onClick={() => onTransfer('move')}>
            {t('fs.moveTo')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="text-destructive hover:bg-destructive/10 hover:text-destructive"
            onClick={() => void onRemove(selected)}
          >
            <Trash className="size-3.5" />
            {t('fs.delete')}
          </Button>
          <Button size="sm" variant="ghost" className="ml-auto" onClick={onClearSelection}>
            {t('common.cancel')}
          </Button>
        </div>
      )}
    </>
  );
}
