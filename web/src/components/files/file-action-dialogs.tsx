import { AsyncButton } from '@/components/async-button';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import type { ConfirmOptions } from '@/contexts/confirm-context';
import { useI18n } from '@/hooks/use-i18n';
import { formatTimestamp } from '@/lib/format';
import {
  NAME_ACTION_LABELS,
  parseModeBits,
  type FileEntry,
  type FileVersion,
  type NameAction,
  type TransferAction,
} from './types';

export function RecoveryBinDialog({
  versions,
  onClose,
  onRestore,
}: {
  versions: FileVersion[] | null;
  onClose: () => void;
  onRestore: (id: string) => Promise<void>;
}) {
  const { t } = useI18n();

  function restoreConfirm(row: FileVersion): ConfirmOptions {
    return row.history
      ? {
          title: t('fs.copyTitle', { name: row.path }),
          description: t('fs.copyDesc'),
          confirmText: t('fs.copy'),
        }
      : {
          title: t('fs.restoreTitle', { name: row.path }),
          description: t('fs.restoreDesc'),
          confirmText: t('fs.restore'),
        };
  }

  return (
    <Dialog open={versions !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-[720px]">
        <DialogHeader>
          <DialogTitle>{t('fs.bin')}</DialogTitle>
        </DialogHeader>
        <div className="max-h-[60vh] divide-y divide-border overflow-y-auto">
          {!versions?.length && (
            <div className="py-6 text-center text-muted-foreground">{t('common.empty')}</div>
          )}
          {versions?.map((row) => (
            <div key={row.id} className="flex items-center gap-4 py-3">
              <div className="flex-1 break-all">
                <div className="font-mono text-xs tabular-nums">{row.path}</div>
                <div className="text-xs text-muted-foreground">
                  {formatTimestamp(row.time)} · {t(row.history ? 'fs.history' : 'fs.trash')}
                </div>
              </div>
              <AsyncButton
                variant="outline"
                size="sm"
                confirm={restoreConfirm(row)}
                onClick={() => onRestore(row.id)}
              >
                {t(row.history ? 'fs.copy' : 'fs.restore')}
              </AsyncButton>
            </div>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function NameActionDialog({
  open,
  mode,
  value,
  onChange,
  onClose,
  onSubmit,
}: {
  open: boolean;
  mode: NameAction;
  value: string;
  onChange: (next: string) => void;
  onClose: () => void;
  onSubmit: () => Promise<void>;
}) {
  const { t } = useI18n();
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t(NAME_ACTION_LABELS[mode])}</DialogTitle>
        </DialogHeader>
        <Input
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={t('fs.namePlaceholder')}
          onKeyDown={(e) => e.key === 'Enter' && void onSubmit()}
        />
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <AsyncButton onClick={onSubmit}>{t('common.confirm')}</AsyncButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export interface TransferModalState {
  action: TransferAction;
  source: FileEntry;
  target: string;
}

export function TransferDialog({
  modal,
  onChange,
  onClose,
  onSubmit,
}: {
  modal: TransferModalState | null;
  onChange: (next: TransferModalState) => void;
  onClose: () => void;
  onSubmit: () => Promise<void>;
}) {
  const { t } = useI18n();
  return (
    <Dialog open={!!modal} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{modal?.action === 'copy' ? t('fs.copyTo') : t('fs.moveTo')}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <div className="rounded-md border border-border bg-muted/40 px-3 py-2 font-mono text-xs break-all text-muted-foreground">
            {modal?.source.path}
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs font-medium">{t('fs.targetPath')}</Label>
            <Input
              value={modal?.target || ''}
              onChange={(e) => modal && onChange({ ...modal, target: e.target.value })}
              className="font-mono text-xs"
            />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <AsyncButton onClick={onSubmit}>{t('common.confirm')}</AsyncButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export interface CompressModalState {
  source: FileEntry;
  format: 'tar.gz' | 'zip';
  archiveName: string;
}

export function CompressDialog({
  modal,
  onChange,
  onClose,
  onSubmit,
}: {
  modal: CompressModalState | null;
  onChange: (next: CompressModalState) => void;
  onClose: () => void;
  onSubmit: () => Promise<void>;
}) {
  const { t } = useI18n();
  return (
    <Dialog open={!!modal} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t('fs.compress')}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label className="text-xs font-medium">{t('fs.archiveFormat')}</Label>
            <NativeSelect
              value={modal?.format || 'tar.gz'}
              onChange={(e) => {
                if (!modal) return;
                const fmt = e.target.value === 'zip' ? 'zip' : 'tar.gz';
                onChange({
                  ...modal,
                  format: fmt,
                  archiveName: `${modal.source.name}.${fmt}`,
                });
              }}
            >
              <NativeSelectOption value="tar.gz">tar.gz (gzip)</NativeSelectOption>
              <NativeSelectOption value="zip">zip</NativeSelectOption>
            </NativeSelect>
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs font-medium">{t('fs.archiveName')}</Label>
            <Input
              value={modal?.archiveName || ''}
              onChange={(e) => modal && onChange({ ...modal, archiveName: e.target.value })}
              className="font-mono text-xs"
            />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <AsyncButton onClick={onSubmit}>{t('common.confirm')}</AsyncButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export interface ChmodModalState {
  entry: FileEntry;
  octal: string;
}

export function ChmodDialog({
  modal,
  onChange,
  onClose,
  onSubmit,
}: {
  modal: ChmodModalState | null;
  onChange: (next: ChmodModalState) => void;
  onClose: () => void;
  onSubmit: () => Promise<void>;
}) {
  const { t } = useI18n();
  const currentBits = modal ? parseModeBits(modal.octal) : 0o644;

  function toggleBit(bit: number) {
    if (!modal) return;
    const next = currentBits ^ bit;
    onChange({ ...modal, octal: `0${next.toString(8).padStart(3, '0')}` });
  }

  return (
    <Dialog open={!!modal} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t('fs.chmod')}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <div className="rounded-md border border-border bg-muted/40 px-3 py-2 font-mono text-xs break-all text-muted-foreground">
            {modal?.entry.path}
          </div>
          <div className="grid grid-cols-3 gap-3">
            {[
              { label: t('fs.chmodOwner'), shift: 6 },
              { label: t('fs.chmodGroup'), shift: 3 },
              { label: t('fs.chmodPublic'), shift: 0 },
            ].map((group) => (
              <div key={group.shift} className="space-y-2 rounded-md border border-border p-3">
                <div className="text-xs font-semibold text-foreground">{group.label}</div>
                {[
                  { label: t('fs.permRead'), val: 4 },
                  { label: t('fs.permWrite'), val: 2 },
                  { label: t('fs.permExec'), val: 1 },
                ].map((perm) => {
                  const bit = perm.val << group.shift;
                  return (
                    <label
                      key={perm.val}
                      className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground"
                    >
                      <input
                        type="checkbox"
                        className="accent-primary"
                        checked={(currentBits & bit) !== 0}
                        onChange={() => toggleBit(bit)}
                      />
                      {perm.label}
                    </label>
                  );
                })}
              </div>
            ))}
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs font-medium">{t('fs.octalMode')}</Label>
            <Input
              value={modal?.octal || ''}
              onChange={(e) => modal && onChange({ ...modal, octal: e.target.value })}
              className="font-mono text-sm"
              placeholder="0644"
            />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <AsyncButton onClick={onSubmit}>{t('common.save')}</AsyncButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
