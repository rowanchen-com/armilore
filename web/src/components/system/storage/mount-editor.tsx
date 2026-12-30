import { useId, useState } from 'react';

import { AsyncButton } from '@/components/common/async-button';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { useI18n } from '@/hooks/use-i18n';
import { newMount, type MountDraft } from './model';

const FS_TYPES = [
  'ext4',
  'ext3',
  'ext2',
  'xfs',
  'btrfs',
  'f2fs',
  'vfat',
  'exfat',
  'nfs',
  'nfs4',
  'cifs',
  'swap',
  'tmpfs',
  'auto',
];

interface Props {
  initial: MountDraft;
  pending: boolean;
  onClose: () => void;
  onSave: (draft: MountDraft) => Promise<void>;
}

export function MountEditor({ initial, pending, onClose, onSave }: Props) {
  const { t } = useI18n();
  const field = useId();
  const [draft, setDraft] = useState(initial);
  const swap = draft.fs_type === 'swap';
  const valid = draft.device.trim() && (swap || draft.mount_point.trim().startsWith('/'));
  function selectType(fsType: string) {
    const defaults = newMount(initial.revision, draft.device, fsType);
    setDraft({
      ...draft,
      fs_type: fsType,
      pass: defaults.pass,
      dump: fsType === 'swap' ? '0' : draft.dump,
      options: swap || fsType === 'swap' ? defaults.options : draft.options,
    });
  }
  return (
    <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent className="max-w-lg" showCloseButton={!pending}>
        <DialogHeader>
          <DialogTitle>{initial.old_device ? t('sysx.fstabEdit') : t('sysx.fstabAdd')}</DialogTitle>
          <DialogDescription>{t('sysx.fstabDesc')}</DialogDescription>
        </DialogHeader>
        <fieldset className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2" disabled={pending}>
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor={field + '-source'}>{t('sysx.fstabDevice')}</Label>
            <Input
              id={field + '-source'}
              className="font-mono text-xs"
              placeholder="UUID=… · /dev/vdb1"
              value={draft.device}
              maxLength={256}
              onChange={(e) => setDraft({ ...draft, device: e.target.value })}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={field + '-path'}>{t('sysx.fstabMountPoint')}</Label>
            <Input
              id={field + '-path'}
              className="font-mono text-xs"
              placeholder="/mnt/data"
              value={swap ? 'none' : draft.mount_point === 'none' ? '' : draft.mount_point}
              disabled={swap}
              maxLength={256}
              onChange={(e) => setDraft({ ...draft, mount_point: e.target.value })}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={field + '-fs'}>{t('sysx.fstabFsType')}</Label>
            <NativeSelect
              id={field + '-fs'}
              value={draft.fs_type}
              onChange={(e) => selectType(e.target.value)}
            >
              {Array.from(new Set([...FS_TYPES, initial.fs_type])).map((fs) => (
                <NativeSelectOption key={fs} value={fs}>
                  {fs}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </div>
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor={field + '-opts'}>{t('sysx.fstabOptions')}</Label>
            <Input
              id={field + '-opts'}
              className="font-mono text-xs"
              placeholder={swap ? 'sw' : 'defaults,nofail'}
              value={draft.options}
              maxLength={256}
              onChange={(e) => setDraft({ ...draft, options: e.target.value })}
            />
          </div>
          {!swap &&
            (['dump', 'pass'] as const).map((key) => (
              <div key={key} className="space-y-1.5">
                <Label htmlFor={field + key}>{t(key === 'pass' ? 'tune.fsck' : 'tune.dump')}</Label>
                <NativeSelect
                  id={field + key}
                  value={draft[key]}
                  onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
                >
                  {(key === 'dump' ? ['0', '1'] : ['0', '1', '2']).map((v) => (
                    <NativeSelectOption key={v} value={v}>
                      {v}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </div>
            ))}
        </fieldset>
        <DialogFooter>
          <Button variant="outline" disabled={pending} onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <AsyncButton
            disabled={pending || !valid}
            onClick={() => onSave({ ...draft, mount_point: swap ? 'none' : draft.mount_point })}
          >
            {t('common.save')}
          </AsyncButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
