import { useMemo } from 'react';
import { ArrowElbowDownRight } from '@phosphor-icons/react';

import { CopyButton } from '@/components/common/copy-button';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useI18n } from '@/hooks/use-i18n';
import { formatBytes } from '@/lib/format';
import {
  deviceActions,
  flatten,
  newMount,
  type BlockDevice,
  type MountDraft,
  type MountList,
} from './model';
import { UsageBar } from './usage-bar';
import { SmartButton } from './smart';

interface Props {
  devices: BlockDevice[];
  mounts?: MountList;
  disabled: boolean;
  onMount: (draft: MountDraft) => void;
}

function DeviceUsage({ device }: { device: BlockDevice }) {
  const { t } = useI18n();
  const total = Number(device.fssize);
  const used = Number(device.fsused);
  if (device.fsused == null || !(total > 0) || !Number.isFinite(used)) return <>—</>;
  return (
    <div className="min-w-36 max-w-60 space-y-0.5 text-xs tabular-nums">
      <UsageBar percent={(used / total) * 100} label={device.path} />
      <div className="text-muted-foreground">
        {formatBytes(used, 1)} / {formatBytes(total, 1)}
      </div>
      {device.fsavail != null && (
        <div className="text-muted-foreground">
          {t('dash.detail.available')} {formatBytes(Number(device.fsavail), 1)}
        </div>
      )}
    </div>
  );
}

export function Devices({ devices, mounts, disabled, onMount }: Props) {
  const { t } = useI18n();
  const rows = useMemo(() => flatten(devices), [devices]);
  const source = useMemo(() => deviceActions(rows, mounts?.entries ?? []), [rows, mounts]);
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{t('sysx.storageDevice')}</TableHead>
          <TableHead>{t('sysx.storageType')}</TableHead>
          <TableHead>{t('sysx.storageSize')}</TableHead>
          <TableHead>{t('sysx.storageFilesystem')}</TableHead>
          <TableHead>{t('system.usage')}</TableHead>
          <TableHead>{t('sysx.storageMount')}</TableHead>
          <TableHead>{t('sysx.storageModel')}</TableHead>
          <TableHead className="text-right">{t('common.actions')}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {!rows.length && (
          <TableRow>
            <TableCell colSpan={8} className="py-8 text-center text-muted-foreground">
              {t('common.empty')}
            </TableCell>
          </TableRow>
        )}
        {rows.map((device) => {
          const id = source(device);
          const points = (device.mountpoints ?? []).filter((point): point is string => !!point);
          return (
            <TableRow key={device.key}>
              <TableCell>
                <div
                  className="flex items-center gap-1"
                  style={{ paddingInlineStart: device.depth * 12 }}
                >
                  {device.depth > 0 && (
                    <ArrowElbowDownRight className="size-3.5 shrink-0 text-muted-foreground" />
                  )}
                  <span className="select-all font-mono text-xs font-medium">{device.path}</span>
                  <CopyButton variant="ghost" size="icon-xs" text={device.path} />
                </div>
                {device.uuid && (
                  <div
                    className="flex items-center gap-1"
                    style={{ paddingInlineStart: device.depth * 12 }}
                  >
                    <span
                      className="max-w-48 truncate font-mono text-xs text-muted-foreground"
                      title={device.uuid}
                    >
                      {device.uuid}
                    </span>
                    <CopyButton variant="ghost" size="icon-xs" text={device.uuid} />
                  </div>
                )}
              </TableCell>
              <TableCell>
                <div className="flex flex-wrap gap-1">
                  <Badge variant={device.type === 'disk' ? 'default' : 'secondary'}>
                    {device.type}
                  </Badge>
                  {device.ro && <Badge variant="outline">{t('sysx.storageReadOnly')}</Badge>}
                </div>
                {device.pttype && device.type === 'disk' && (
                  <div className="mt-1 text-xs text-muted-foreground uppercase">
                    {device.pttype}
                  </div>
                )}
              </TableCell>
              <TableCell className="whitespace-nowrap tabular-nums">
                {device.size == null ? '—' : formatBytes(device.size)}
              </TableCell>
              <TableCell className="max-w-40 font-mono text-xs">
                {device.fstype || '—'}
                {device.label && (
                  <span className="block truncate text-muted-foreground" title={device.label}>
                    {device.label}
                  </span>
                )}
              </TableCell>
              <TableCell>
                <DeviceUsage device={device} />
              </TableCell>
              <TableCell className="max-w-52 font-mono text-xs">
                {points.length
                  ? points.map((point) => (
                      <span key={point} className="block truncate" title={point}>
                        {point}
                      </span>
                    ))
                  : '—'}
              </TableCell>
              <TableCell
                className="max-w-40 truncate text-xs text-muted-foreground"
                title={device.model || undefined}
              >
                {device.model || '—'}
                {device.tran && <span className="block uppercase">{device.tran}</span>}
              </TableCell>
              <TableCell className="text-right">
                <div className="inline-flex items-center gap-1">
                  {device.type === 'disk' && (
                    <SmartButton device={device.path} disabled={disabled} />
                  )}
                  {id && mounts && device.fstype && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={disabled}
                      onClick={() =>
                        onMount(newMount(mounts.revision, id, device.fstype!, device.ro))
                      }
                    >
                      {t('sysx.fstabAdd')}
                    </Button>
                  )}
                </div>
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
