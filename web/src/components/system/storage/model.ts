export interface BlockDevice {
  path: string;
  name: string;
  type: string;
  size: number | null;
  ro: boolean;
  label: string | null;
  uuid: string | null;
  partuuid: string | null;
  pttype: string | null;
  model: string | null;
  tran: string | null;
  fstype: string | null;
  fssize: string | number | null;
  fsused: string | number | null;
  fsavail: string | number | null;
  mountpoints?: (string | null)[] | null;
  children?: BlockDevice[];
}

export interface RaidArray {
  name: string;
  level: string | null;
  state: string;
  disks: number | null;
  degraded: number | null;
  members: string[];
  action: string | null;
  progress: number | null;
}

export interface Inventory {
  devices: BlockDevice[];
  arrays: RaidArray[];
  raid: string;
}

export interface MountFields {
  device: string;
  mount_point: string;
  fs_type: string;
  options: string;
  dump: string;
  pass: string;
}

export interface MountEntry extends MountFields {
  mounted: boolean;
  conflict: boolean;
  protected: boolean;
}

export interface MountList {
  revision: string;
  entries: MountEntry[];
}

export interface MountDraft extends MountFields {
  revision: string;
  old_device?: string;
  old_mount_point?: string;
}

export type DeviceRow = BlockDevice & { depth: number; key: string };

export function flatten(devices: BlockDevice[], parent = '', depth = 0): DeviceRow[] {
  return devices.flatMap((device) => {
    const key = parent + '/' + device.path;
    return [{ ...device, key, depth }, ...flatten(device.children ?? [], key, depth + 1)];
  });
}

const mountable = new Set([
  'ext2',
  'ext3',
  'ext4',
  'xfs',
  'btrfs',
  'vfat',
  'exfat',
  'f2fs',
  'swap',
]);

export function deviceActions(rows: DeviceRow[], entries: MountEntry[]) {
  const paths = new Map<string, Set<string>>();
  const configured = new Set(entries.map((entry) => entry.device));
  for (const row of rows) {
    for (const [tag, value] of [
      ['UUID', row.uuid],
      ['PARTUUID', row.partuuid],
    ] as const) {
      if (!value) continue;
      const id = tag + '=' + value;
      const group = paths.get(id) ?? new Set<string>();
      group.add(row.path);
      paths.set(id, group);
    }
  }
  return (device: DeviceRow) => {
    if (
      !device.fstype ||
      !mountable.has(device.fstype) ||
      device.children?.length ||
      (device.mountpoints ?? []).some(Boolean)
    )
      return;
    const uuid = 'UUID=' + device.uuid;
    const partition = 'PARTUUID=' + device.partuuid;
    if (
      configured.has(device.path) ||
      (device.uuid && configured.has(uuid)) ||
      (device.partuuid && configured.has(partition)) ||
      (device.label && configured.has('LABEL=' + device.label))
    )
      return;
    if (device.uuid && paths.get(uuid)?.size === 1) return uuid;
    if (device.partuuid && paths.get(partition)?.size === 1) return partition;
    return device.path;
  };
}

export function newMount(
  revision: string,
  device = '',
  fsType = 'ext4',
  readOnly = false,
): MountDraft {
  const swap = fsType === 'swap';
  return {
    revision,
    device,
    mount_point: swap ? 'none' : '',
    fs_type: fsType,
    options: swap ? 'sw' : readOnly ? 'ro,nofail' : 'defaults,nofail',
    dump: '0',
    pass: fsType.startsWith('ext') ? '2' : '0',
  };
}

export function editMount(revision: string, entry: MountEntry): MountDraft {
  const { device, mount_point, fs_type, options, dump, pass } = entry;
  return {
    revision,
    old_device: device,
    old_mount_point: mount_point,
    device,
    mount_point,
    fs_type,
    options,
    dump,
    pass,
  };
}
