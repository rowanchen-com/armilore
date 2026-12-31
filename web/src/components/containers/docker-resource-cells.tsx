import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { Badge } from '@/components/ui/badge';
import { ContainerStatus } from './container-status';
import { ContainerPortsCell } from './container-ports';
import { ContainerUsageCell } from './container-usage';
import type { ContainerUsage } from '@/lib/docker/api';
import { CopyButton } from '@/components/common/copy-button';
import { dockerBytes, type DockerRow, type DockerResource } from '@/lib/docker/resources';
import type { MessageKey, Translate } from '@/lib/i18n';

import { labels, type Check } from '@/lib/docker/image-check';
import { formatBytes, formatTimestamp } from '@/lib/format';

export interface CellTools {
  localBackups?: boolean;
  updates?: ReadonlyMap<string, Check>;
  openUpdate: (row: DockerRow) => void;
  inspect?: () => void;
  statusControl?: ReactNode;
  openProject?: (project: string) => void;
  openPorts: (row: DockerRow) => void;
  openUsage: (id: string, name: string) => void;
  samples?: Record<string, ContainerUsage>;
}
interface Column {
  key: MessageKey;
  order?: (row: DockerRow) => string | number | undefined;
  className?: string;
  render: (row: DockerRow, name: string, t: Translate, tools: CellTools) => ReactNode;
}

export function resourceName(row: DockerRow, tab: DockerResource) {
  if (tab !== 'images') return row.Names || row.Name || '';
  return row.Repository && row.Repository !== '<none>' && row.Tag && row.Tag !== '<none>'
    ? row.Repository + ':' + row.Tag
    : row.ID || '';
}

export type ResourceSort = { key: MessageKey; descending: boolean };

const names = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

export function sortResources(rows: DockerRow[], tab: DockerResource, sort?: ResourceSort) {
  const order = sort && columns[tab].find((column) => column.key === sort.key)?.order;
  if (!order || !sort) return rows;
  return rows
    .map((row) => ({ row, value: order(row) }))
    .sort((a, b) => {
      if (a.value === undefined || b.value === undefined)
        return Number(a.value === undefined) - Number(b.value === undefined);
      const diff =
        typeof a.value === 'number' && typeof b.value === 'number'
          ? a.value - b.value
          : names.compare(String(a.value), String(b.value));
      return sort.descending ? -diff : diff;
    })
    .map((item) => item.row);
}

const identity: Column = {
  key: 'common.name',
  order: (row) => row.Names || row.Name,
  render(row, name, t, { openProject, inspect, localBackups }) {
    const project = row.ComposeProject;
    const caption = [project, row.ComposeService].filter(Boolean).join(' / ');
    return (
      <>
        <div className="max-w-48 truncate font-medium 2xl:max-w-64" title={name}>
          {inspect ? (
            <button
              type="button"
              className="block max-w-full cursor-pointer truncate text-left hover:text-primary hover:underline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
              onClick={inspect}
              aria-label={t('containers.inspect') + ' · ' + name}
            >
              {name}
            </button>
          ) : (
            name
          )}
        </div>
        {row.PanelNetwork && <Badge variant="secondary">Armilore</Badge>}
        {row.ID && (
          <div className="flex max-w-48 items-center gap-1 text-xs text-muted-foreground 2xl:max-w-64">
            <span className="font-mono" title={row.ID}>
              {row.ID.replace('sha256:', '').slice(0, 12)}
            </span>
            <CopyButton text={row.ID} size="icon-xs" variant="ghost" className="size-5 shrink-0" />
            {openProject && project && (
              <button
                type="button"
                className="min-w-0 truncate font-medium text-primary hover:underline"
                title={caption}
                onClick={() => openProject(project)}
              >
                {caption}
              </button>
            )}
          </div>
        )}
        {localBackups && row.AppBackup && (
          <Link
            className="block text-xs text-primary hover:underline"
            to={'/backups?record=' + row.AppBackup}
          >
            {t('bk.history')} #{row.AppBackup}
          </Link>
        )}
        {row.Protected && (
          <span className="text-xs font-medium text-muted-foreground">
            {t(row.Managed != null ? 'containers.pendingService' : 'containers.protected')}
          </span>
        )}
        {row.Managed != null && (
          <span className="text-2xs text-muted-foreground">
            {t(row.Managed ? 'containers.local' : 'containers.external')}
          </span>
        )}
      </>
    );
  },
};
const status: Column = {
  key: 'common.status',
  order: (row) => row.State || row.Status,
  render: (row, _, t, { statusControl }) => statusControl ?? <ContainerStatus row={row} t={t} />,
};
const created: Column = {
  key: 'common.created',
  order(row) {
    if (!row.CreatedAt) return;
    const stamp = Date.parse(
      row.CreatedAt.replace(
        /^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d)(?:\.\d+)? ([+-]\d\d)(\d\d).*$/,
        '$1T$2$3:$4',
      ),
    );
    return Number.isFinite(stamp) ? stamp : undefined;
  },
  render: (row) =>
    row.CreatedAt ? (
      <time title={row.CreatedAt} className="whitespace-nowrap tabular-nums">
        {row.CreatedAt.slice(0, 19).replace('T', ' ')}
      </time>
    ) : (
      '—'
    ),
};
const driver: Column = {
  key: 'containers.driver',
  order: (row) => row.Driver,
  render: (row) => row.Driver,
};

function addressColumn(key: MessageKey, field: 'Subnet' | 'Gateway' | 'IPRange'): Column {
  return {
    key,
    order: (row) => row.IPAM?.[0]?.[field],
    render: (row) =>
      row.IPAM?.length ? (
        <div className="grid gap-0.5 text-sm tabular-nums">
          {row.IPAM.map((pool, i) => (
            <span key={i} className="whitespace-nowrap">
              {pool[field] || '—'}
            </span>
          ))}
        </div>
      ) : (
        '—'
      ),
  };
}

export const columns: Record<DockerResource, Column[]> = {
  containers: [
    identity,
    status,
    {
      key: 'containers.stats',
      render(row, name, _t, { samples, openUsage }) {
        const id = row.ID;
        if (!id || row.State !== 'running') return '—';
        return (
          <ContainerUsageCell
            sample={samples?.[id]}
            loading={!samples}
            onClick={() => openUsage(id, name)}
          />
        );
      },
    },
    {
      key: 'containers.image',
      order: (row) => row.Image,
      className: 'max-w-56 text-xs',
      render: (row, _name, t, { updates, openUpdate }) => {
        const update = row.ID ? updates?.get(row.ID) : undefined;
        return (
          <>
            <span className="block truncate font-mono" title={row.Image}>
              {row.Image}
            </span>
            {update && (
              <button
                type="button"
                className="mt-1 block max-w-full cursor-pointer truncate text-xs font-medium text-primary underline-offset-2 hover:underline focus-visible:underline"
                title={[update.target, formatTimestamp(update.checked_at)].join(' · ')}
                onClick={() => openUpdate(row)}
              >
                {t(labels[update.state])}
                {update.state === 'version' && ' → ' + update.target}
              </button>
            )}
          </>
        );
      },
    },
    {
      key: 'containers.ports',
      className: 'max-w-56',
      render: (row, name, t, { openPorts, inspect }) => {
        if (inspect && ['created', 'exited', 'dead'].includes(row.State ?? '')) {
          return (
            <button
              type="button"
              onClick={inspect}
              aria-label={t('containers.viewPortConfig') + ' · ' + name}
              className="cursor-pointer text-xs text-primary hover:underline focus-visible:outline-2 focus-visible:outline-ring"
            >
              {t('containers.viewPortConfig')}
            </button>
          );
        }
        return row.Ports ? <ContainerPortsCell raw={row.Ports} open={() => openPorts(row)} /> : '—';
      },
    },
    {
      key: 'containers.networks',
      order: (row) => row.Networks,
      className: 'max-w-40 truncate',
      render: (row) => <span title={row.Networks}>{row.Networks || '—'}</span>,
    },
    created,
  ],
  images: [
    { ...identity, key: 'containers.image', order: (row) => resourceName(row, 'images') },
    {
      key: 'containers.size',
      order: (row) => dockerBytes(row.Size || ''),
      render: (row) => row.Size,
    },
    {
      key: 'containers.imageUsage',
      order: (row) => row.Usage,
      render: (row, _name, t) =>
        row.Dangling ? (
          <Badge variant="secondary">{t('containers.imageDangling')}</Badge>
        ) : (
          (row.Usage ?? '—')
        ),
    },
    created,
  ],
  networks: [
    identity,
    {
      ...driver,
      render: (row, _, t) => (
        <div className="grid gap-0.5">
          <span>{row.Driver}</span>
          <span className="text-xs text-muted-foreground">
            {[row.Scope, row.Internal && t('dk.internal')].filter(Boolean).join(' · ')}
          </span>
        </div>
      ),
    },
    addressColumn('dk.subnet', 'Subnet'),
    addressColumn('dk.gateway', 'Gateway'),
    addressColumn('containers.pool', 'IPRange'),
    created,
  ],
  volumes: [
    identity,
    driver,
    {
      key: 'containers.imageUsage',
      order: (row) => row.Usage,
      render: (row, _, t, { inspect }) => {
        if (row.Usage == null) return '—';
        if (!row.Usage)
          return <span className="text-muted-foreground">{t('containers.imageUnused')}</span>;
        const label = [row.References?.[0], row.Usage > 1 ? '+' + (row.Usage - 1) : null]
          .filter(Boolean)
          .join(' ');
        return (
          <button
            type="button"
            disabled={!inspect}
            onClick={inspect}
            className="max-w-48 truncate text-left enabled:cursor-pointer enabled:text-primary enabled:hover:underline"
            title={row.References?.join(', ')}
          >
            {label}
          </button>
        );
      },
    },
    {
      key: 'containers.size',
      order: (row) => row.VolumeBytes,
      render: (row) => (row.VolumeBytes == null ? '—' : formatBytes(row.VolumeBytes)),
    },
    {
      key: 'containers.mountpoint',
      order: (row) => row.Mountpoint,
      className: 'max-w-96 truncate font-mono text-xs',
      render: (row) => <span title={row.Mountpoint}>{row.Mountpoint}</span>,
    },
    created,
  ],
  compose: [
    { ...identity, key: 'containers.project' },
    status,
    {
      key: 'containers.config',
      order: (row) => row.ConfigFiles,
      className: 'max-w-96 truncate font-mono text-xs',
      render: (row) => <span title={row.ConfigFiles}>{row.ConfigFiles}</span>,
    },
  ],
};
