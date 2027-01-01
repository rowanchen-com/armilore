import { useId, useState } from 'react';
import { HardDrives, PencilSimple, Plus, Trash } from '@phosphor-icons/react';

import { AsyncButton } from '@/components/common/async-button';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  DialogPresence,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useI18n } from '@/hooks/use-i18n';
import { editMount, newMount, type MountDraft, type MountEntry, type MountList } from './model';

interface Props {
  mounts: MountList;
  disabled: boolean;
  onEdit: (draft: MountDraft) => void;
  onSubmit: (method: 'PUT' | 'DELETE', fields: Record<string, unknown>) => Promise<void>;
}

export function Mounts({ mounts, disabled, onEdit, onSubmit }: Props) {
  const { t } = useI18n();
  const field = useId();
  const [removal, setRemoval] = useState<{ entry: MountEntry; revision: string }>();
  const [unmount, setUnmount] = useState(false);
  const { entries, revision } = mounts;

  async function remove() {
    if (!removal) return;
    const { device, mount_point } = removal.entry;
    await onSubmit('DELETE', { device, mount_point, revision: removal.revision, unmount });
    setRemoval(undefined);
  }
  return (
    <Card id="fstab" className="scroll-mt-4">
      <CardHeader className="flex-wrap gap-2">
        <CardTitle className="flex items-center gap-2 text-sm">
          <HardDrives className="size-4 text-primary" />
          {t('sysx.fstabTitle')}
        </CardTitle>
        <Button size="sm" disabled={disabled} onClick={() => onEdit(newMount(revision))}>
          <Plus weight="bold" className="size-3.5" />
          {t('sysx.fstabAdd')}
        </Button>
      </CardHeader>
      <CardContent className="p-0">
        {entries.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted-foreground">{t('common.empty')}</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('sysx.fstabDevice')}</TableHead>
                <TableHead>{t('sysx.fstabMountPoint')}</TableHead>
                <TableHead>{t('sysx.fstabFsType')}</TableHead>
                <TableHead>{t('sysx.fstabOptions')}</TableHead>
                <TableHead>{t('common.status')}</TableHead>
                <TableHead className="text-right">{t('common.actions')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {entries.map((entry, index) => {
                const { device, mount_point, mounted, conflict, fs_type } = entry;
                const swap = fs_type === 'swap';
                const action = swap
                  ? mounted
                    ? 'swapoff'
                    : 'swapon'
                  : t(mounted ? 'sysx.unmount' : 'sysx.mount');
                const label = swap ? device : device + ' → ' + mount_point;
                return (
                  <TableRow key={JSON.stringify([device, mount_point, index])}>
                    <TableCell className="max-w-64 truncate font-mono text-xs" title={device}>
                      {device}
                    </TableCell>
                    <TableCell className="max-w-48 truncate font-mono text-xs" title={mount_point}>
                      {swap ? '—' : mount_point}
                    </TableCell>
                    <TableCell className="font-mono text-xs">{fs_type}</TableCell>
                    <TableCell
                      className="max-w-48 truncate font-mono text-xs text-muted-foreground"
                      title={entry.options}
                    >
                      {entry.options}
                    </TableCell>
                    <TableCell>
                      <Badge variant={conflict ? 'warning' : mounted ? 'success' : 'secondary'}>
                        {conflict
                          ? t('sysx.fstabConflict')
                          : swap
                            ? t(mounted ? 'common.enabled' : 'common.disabled')
                            : t(mounted ? 'sysx.fstabMounted' : 'sysx.fstabUnmounted')}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-right">
                      {entry.protected ? (
                        <Badge variant="outline">{t('sysx.fstabProtected')}</Badge>
                      ) : (
                        <div className="inline-flex items-center gap-1">
                          {!conflict && (
                            <AsyncButton
                              size="sm"
                              variant="outline"
                              disabled={disabled}
                              confirm={{
                                title: action,
                                description: label,
                                confirmText: action,
                                destructive: mounted,
                              }}
                              onClick={() =>
                                onSubmit('PUT', { revision, device, mount_point, active: !mounted })
                              }
                            >
                              {action}
                            </AsyncButton>
                          )}
                          <Button
                            size="icon-sm"
                            variant="ghost"
                            disabled={disabled || conflict}
                            title={t('sysx.fstabEdit')}
                            aria-label={t('sysx.fstabEdit') + ' · ' + label}
                            onClick={() => onEdit(editMount(revision, entry))}
                          >
                            <PencilSimple className="size-3.5" />
                          </Button>
                          <Button
                            size="icon-sm"
                            variant="ghost"
                            disabled={disabled}
                            title={t('common.delete')}
                            aria-label={t('common.delete') + ' · ' + label}
                            onClick={() => {
                              setUnmount(false);
                              setRemoval({ entry, revision });
                            }}
                          >
                            <Trash className="size-3.5 text-destructive" />
                          </Button>
                        </div>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </CardContent>
      <DialogPresence>
        {removal && (
          <Dialog open onOpenChange={(open) => !open && !disabled && setRemoval(undefined)}>
            <DialogContent className="max-w-md" showCloseButton={!disabled}>
              <DialogHeader>
                <DialogTitle>{t('sysx.removeMount')}</DialogTitle>
                <DialogDescription className="break-all font-mono">
                  {removal.entry.device} → {removal.entry.mount_point} ({removal.entry.fs_type})
                </DialogDescription>
              </DialogHeader>
              {removal.entry.mounted && (
                <div className="flex items-center gap-2">
                  <Switch
                    id={field}
                    disabled={disabled}
                    checked={unmount}
                    onCheckedChange={setUnmount}
                  />
                  <Label htmlFor={field}>
                    {t(
                      removal.entry.fs_type === 'swap'
                        ? 'sysx.swapOffOnDelete'
                        : 'sysx.fstabUnmountOnDelete',
                    )}
                  </Label>
                </div>
              )}
              <DialogFooter>
                <Button variant="outline" disabled={disabled} onClick={() => setRemoval(undefined)}>
                  {t('common.cancel')}
                </Button>
                <AsyncButton variant="destructive" disabled={disabled} onClick={remove}>
                  {t('common.delete')}
                </AsyncButton>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        )}
      </DialogPresence>
    </Card>
  );
}
