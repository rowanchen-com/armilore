import { ContainerStatus } from './container-status';
import type { ReactNode } from 'react';
import { CopyButton } from '@/components/common/copy-button';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { useI18n } from '@/hooks/use-i18n';
import { formatBytes, formatTimestamp } from '@/lib/format';
import type { Detail } from '@/lib/docker/api';
import { cn } from '@/lib/utils';
import { ContainerLimitsSummary, type ContainerLimits } from './container-limits';

type Port = { HostIp: string; HostPort: string };
export interface InspectData extends ContainerLimits {
  ID?: string;
  Name?: string;
  Created?: string;
  CreatedAt?: string;
  StartedAt?: string;
  FinishedAt?: string;
  OOMKilled?: boolean;
  HealthChecks?: { Start: string; End: string; ExitCode: number }[];
  State?: string;
  Runtime?: {
    ExtraHosts?: string[] | null;
    Dns?: string[] | null;
    Ulimits?: { Name: string; Soft: number; Hard: number }[] | null;
    CapDrop?: string[] | null;
    NoNewPrivileges: boolean;
    AutoRemove: boolean;
    StopSignal?: string | null;
    StopTimeout?: number | null;
    OpenStdin: boolean;
    Tty: boolean;
    Init: boolean;
    Tmpfs?: { Target: string; Size?: number; Mode?: number }[];
  };
  ExitCode?: number;
  Health?: string;
  HealthFailures?: number;
  RestartCount?: number;
  User?: string;
  Image?: string;
  ImageID?: string;
  Author?: string;
  Comment?: string;
  Variant?: string;
  Layers?: string[];
  Hostname?: string;
  WorkingDir?: string;
  ReadOnlyRootfs?: boolean;
  Networks?: Record<string, { IPAddress?: string; GlobalIPv6Address?: string }>;
  Ports?: Record<string, Port[] | null | Record<string, never>> | null;
  PortBindings?: Record<string, Port[] | null> | null;
  ExposedPorts?: Record<string, unknown> | null;
  PublishAllPorts?: boolean;
  Mounts?: {
    Source?: string;
    Name?: string;
    Destination: string;
    RW: boolean;
    Type: string;
    Propagation?: string;
  }[];
  Consumers?: {
    id: string;
    name: string;
    state: string;
    project?: string;
    service?: string;
    mounts: { destination: string; rw: boolean }[];
  }[];
  Driver?: string;
  Scope?: string;
  Mountpoint?: string;
  IPAM?: {
    Subnet?: string;
    Gateway?: string;
    IPRange?: string;
    AuxiliaryAddresses?: Record<string, string>;
  }[];
  Internal?: boolean;
  Type?: string;
  Labels?: Record<string, string>;
  Containers?: Record<string, { Name: string; IPv4Address?: string; IPv6Address?: string }>;
  OS?: string;
  Architecture?: string;
  Size?: number;
  Tags?: string[];
  Digests?: string[];
  Volumes?: Record<string, unknown>;
}

function localDate(raw?: string) {
  if (!raw || raw.startsWith('0001-')) return;
  return formatTimestamp(Date.parse(raw) / 1000);
}

function PortDetails({ data }: { data: InspectData }) {
  const { t } = useI18n();
  const targets = new Set([
    ...Object.keys(data.Ports ?? {}),
    ...Object.keys(data.PortBindings ?? {}),
    ...Object.keys(data.ExposedPorts ?? {}),
  ]);
  const actual: string[] = [],
    configured: string[] = [],
    hidden: string[] = [];
  function mapping({ HostIp: ip, HostPort: port }: Port, target: string) {
    const host = ip?.includes(':') ? '[' + ip + ']' : ip || '*';
    return host + ':' + (!port || port === '0' ? t('containers.autoPort') : port) + ' → ' + target;
  }
  for (const target of [...targets].sort(
    (a, b) => parseInt(a, 10) - parseInt(b, 10) || a.localeCompare(b),
  )) {
    const bindings = data.Ports?.[target];
    const live =
      Array.isArray(bindings) && !['exited', 'dead', 'created'].includes(data.State ?? '')
        ? bindings
        : [];
    const requested = data.PortBindings?.[target] ?? [];
    const assigned = live.map((row) => mapping(row, target));
    actual.push(...assigned);
    if (requested.length) {
      configured.push(
        ...requested.map((row) => mapping(row, target)).filter((line) => !assigned.includes(line)),
      );
    } else if (data.PublishAllPorts) {
      configured.push(t('containers.autoPort') + ' → ' + target);
    } else if (!live.length) hidden.push(target);
  }
  const active = actual.join('\n'),
    planned = configured.join('\n'),
    unpublished = hidden.join('\n');
  return (
    <>
      {active && <Field label={t('containers.publishedPorts')} value={active} copy={active} />}
      {planned && <Field label={t('containers.configuredPorts')} value={planned} copy={planned} />}
      {unpublished && (
        <Field label={t('containers.notPublished')} value={unpublished} copy={unpublished} />
      )}
      {!targets.size && (
        <Field
          label={t('containers.ports')}
          value={data.PublishAllPorts ? t('containers.publishAll') : null}
        />
      )}
    </>
  );
}

function RuntimeDetails({ runtime }: { runtime: NonNullable<InspectData['Runtime']> }) {
  const { t } = useI18n();
  const limits = runtime.Ulimits?.map(
    ({ Name, Soft, Hard }) => Name + '=' + Soft + ':' + Hard,
  ).join('\n');
  const flags = [
    runtime.Init && 'Init',
    runtime.Tty && 'TTY',
    runtime.OpenStdin && 'STDIN',
    runtime.AutoRemove && '--rm',
    runtime.NoNewPrivileges && 'no-new-privileges',
    ...(runtime.CapDrop ?? []).map((cap) => '--cap-drop=' + cap),
  ]
    .filter(Boolean)
    .join(' · ');
  const tmpfs = runtime.Tmpfs?.map((item) =>
    [item.Target, item.Size ? formatBytes(item.Size) : '', item.Mode ? item.Mode.toString(8) : '']
      .filter(Boolean)
      .join(' · '),
  ).join('\n');
  return (
    <>
      {!!runtime.Dns?.length && (
        <Field label="DNS" value={runtime.Dns.join('\n')} copy={runtime.Dns.join('\n')} />
      )}
      {!!runtime.ExtraHosts?.length && (
        <Field
          label="/etc/hosts"
          value={runtime.ExtraHosts.join('\n')}
          copy={runtime.ExtraHosts.join('\n')}
        />
      )}
      {limits && <Field label="ulimit" value={limits} copy={limits} />}
      {tmpfs && <Field label="tmpfs" value={tmpfs} copy={tmpfs} />}
      {flags && <Field label={t('containers.startup')} value={flags} />}
      {runtime.StopSignal && (
        <Field label={t('containers.stopSignal')} value={runtime.StopSignal} />
      )}
      {runtime.StopTimeout != null && (
        <Field label={t('containers.stopTimeout')} value={runtime.StopTimeout} />
      )}
    </>
  );
}

function Field({ label, value, copy }: { label: string; value: ReactNode; copy?: string }) {
  return (
    <div className="grid min-w-0 items-start gap-1 py-2.5 sm:grid-cols-[minmax(7rem,22%)_minmax(0,1fr)] sm:gap-4">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="flex min-w-0 items-start justify-between gap-2">
        <div className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]">
          {value === '' || value == null ? '—' : value}
        </div>
        {copy && <CopyButton text={copy} size="icon-xs" variant="ghost" />}
      </dd>
    </div>
  );
}

export function DockerInspect({
  kind,
  data,
  text,
  full,
  inspect,
}: {
  inspect: (id: string, name: string) => void;
  kind: Detail['kind'];
  data: InspectData;
  text: string;
  full: boolean;
}) {
  const { locale, t } = useI18n();
  const d = data;
  const container = kind === 'inspect';
  const ports = Object.keys(d.Ports ?? {}).join('\n');
  const networks = Object.entries(d.Networks ?? {})
    .map(([name, n]) => [name, n.IPAddress, n.GlobalIPv6Address].filter(Boolean).join(' · '))
    .join('\n');
  const mounts = (d.Mounts ?? [])
    .map((m) =>
      [
        m.Type,
        m.Type === 'tmpfs' ? m.Destination : (m.Name || m.Source || '—') + ' → ' + m.Destination,
        m.RW ? 'rw' : 'ro',
        m.Propagation,
      ]
        .filter(Boolean)
        .join(' · '),
    )
    .join('\n');
  const members = Object.values(d.Containers ?? {})
    .map((m) => [m.Name, m.IPv4Address, m.IPv6Address].filter(Boolean).join(' · '))
    .join('\n');
  const pairs = (values?: Record<string, string>) =>
    Object.entries(values ?? {})
      .map(([k, v]) => k + '=' + v)
      .join('\n');
  const reserved = d.IPAM?.map((n) => pairs(n.AuxiliaryAddresses))
    .filter(Boolean)
    .join('\n');
  const pools = d.IPAM?.map((n) => n.IPRange)
    .filter(Boolean)
    .join('\n');
  const height = full ? 'h-[calc(100dvh-11rem)]' : 'max-h-[60dvh] min-h-40';
  return (
    <Tabs defaultValue="overview" className="min-w-0">
      <TabsList>
        <TabsTrigger value="overview">{t('nav.dashboard')}</TabsTrigger>
        <TabsTrigger value="json">JSON</TabsTrigger>
      </TabsList>
      <TabsContent
        value="overview"
        className={cn('overflow-auto pr-2 text-sm tabular-nums', height)}
      >
        <dl className="divide-y">
          {d.ID && <Field label="ID" value={<code className="text-xs">{d.ID}</code>} copy={d.ID} />}
          {d.Name && <Field label={t('common.name')} value={d.Name.replace(/^\//, '')} />}
          {container && (
            <>
              <Field
                label={t('common.status')}
                value={
                  <div className="flex flex-wrap items-center gap-2">
                    <ContainerStatus row={d} t={t} />
                    {d.OOMKilled && (
                      <span className="text-destructive">{t('containers.oomKilled')}</span>
                    )}
                    {d.Health && d.HealthFailures != null && (
                      <span>
                        {t('containers.healthFailures')} · {d.HealthFailures}
                      </span>
                    )}
                  </div>
                }
              />
              {!!d.HealthChecks?.length && (
                <Field
                  label={t('containers.healthChecks')}
                  value={
                    <ol className="space-y-1">
                      {d.HealthChecks.map((check, index) => {
                        const elapsed = Date.parse(check.End) - Date.parse(check.Start);
                        return (
                          <li
                            key={check.Start + index}
                            className="flex flex-wrap items-center gap-x-3 gap-y-1"
                          >
                            <Badge variant={check.ExitCode === 0 ? 'success' : 'destructive'}>
                              {t('containers.exitCode')} {check.ExitCode}
                            </Badge>
                            <span title={check.Start}>{localDate(check.Start)}</span>
                            {Number.isFinite(elapsed) && elapsed >= 0 && (
                              <span className="text-muted-foreground">
                                {elapsed.toLocaleString(locale)} ms
                              </span>
                            )}
                          </li>
                        );
                      })}
                    </ol>
                  }
                />
              )}
              {['dead', 'exited', 'restarting'].includes(d.State ?? '') && (
                <Field label={t('containers.exitCode')} value={d.ExitCode} />
              )}
              {localDate(d.FinishedAt) && (
                <Field label={t('containers.finishedAt')} value={localDate(d.FinishedAt)} />
              )}
              <Field label={t('containers.image')} value={d.Image} copy={d.Image} />
              {d.ImageID && (
                <Field
                  label={t('containers.image') + ' ID'}
                  value={<code className="text-xs">{d.ImageID}</code>}
                  copy={d.ImageID}
                />
              )}
              <Field label={t('containers.started')} value={localDate(d.StartedAt)} />
              <Field label={t('containers.restartCount')} value={d.RestartCount} />
              <PortDetails data={d} />
              <Field label={t('containers.networks')} value={networks} />
              <Field label={t('containers.bindings')} value={mounts} copy={mounts} />
              <Field label={t('containers.hostname')} value={d.Hostname} />
              <Field label={t('containers.user')} value={d.User} />
              <Field label={t('containers.workdir')} value={d.WorkingDir} />
              {d.Runtime && <RuntimeDetails runtime={d.Runtime} />}
              {d.ReadOnlyRootfs != null && (
                <Field
                  label={t('containers.readOnlyRoot')}
                  value={t(d.ReadOnlyRootfs ? 'common.enabled' : 'common.disabled')}
                />
              )}
            </>
          )}
          {kind === 'image' && (
            <>
              <Field
                label={t('containers.tags')}
                value={d.Tags?.join('\n')}
                copy={d.Tags?.join('\n')}
              />
              {d.Author && <Field label={t('containers.imageAuthor')} value={d.Author} />}
              {d.Comment && <Field label={t('containers.imageComment')} value={d.Comment} />}
              <Field
                label={t('containers.digests')}
                value={d.Digests?.join('\n')}
                copy={d.Digests?.join('\n')}
              />
              <Field
                label={t('dash.arch')}
                value={[d.OS, d.Architecture, d.Variant].filter(Boolean).join('/')}
              />
              <Field
                label={t('containers.size')}
                value={d.Size != null ? formatBytes(d.Size) : null}
              />
              {!!d.Layers?.length && (
                <Field
                  label={t('containers.layers')}
                  value={
                    <details>
                      <summary className="cursor-pointer tabular-nums">{d.Layers.length}</summary>
                      <ol className="mt-2 max-h-48 space-y-1 overflow-auto font-mono text-xs">
                        {d.Layers.map((id, index) => (
                          <li key={index} className="flex items-start gap-2">
                            <span className="w-6 shrink-0 text-right text-muted-foreground">
                              {index + 1}
                            </span>
                            <span>{id}</span>
                          </li>
                        ))}
                      </ol>
                    </details>
                  }
                  copy={d.Layers.join('\n')}
                />
              )}
              <Field label={t('containers.ports')} value={ports} copy={ports} />
              <Field
                label={t('containers.volumes')}
                value={Object.keys(d.Volumes ?? {}).join('\n')}
              />
            </>
          )}
          {d.Labels && Object.keys(d.Labels).length > 0 && (
            <Field label={t('containers.netLabels')} value={pairs(d.Labels)} />
          )}
          {d.Type && <Field label={t('containers.volumeType')} value={d.Type} />}
          {d.Scope && <Field label={t('containers.scope')} value={d.Scope} />}
          {d.Driver && <Field label={t('containers.driver')} value={d.Driver} />}
          {kind === 'network' && (
            <>
              <Field
                label={t('dk.subnet') + ' / ' + t('dk.gateway')}
                value={d.IPAM?.map((n) => [n.Subnet, n.Gateway].filter(Boolean).join(' · ')).join(
                  '\n',
                )}
              />
              {d.Internal != null && (
                <Field
                  label={t('dk.internal')}
                  value={t(d.Internal ? 'common.enabled' : 'common.disabled')}
                />
              )}
              {pools && <Field label={t('containers.pool')} value={pools} />}
              {reserved && <Field label={t('containers.reserved')} value={reserved} />}
              <Field label={t('containers.containers')} value={members} />
            </>
          )}
          {kind === 'volume' && (
            <>
              <Field label={t('containers.mountpoint')} value={d.Mountpoint} copy={d.Mountpoint} />
              <Field
                label={t('containers.imageUsage')}
                value={
                  !d.Consumers ? (
                    t('containers.volumeUsageUnknown')
                  ) : d.Consumers.length === 0 ? (
                    t('containers.imageUnused')
                  ) : (
                    <ul className="space-y-3">
                      {d.Consumers.map((user) => (
                        <li key={user.id} className="space-y-1">
                          <div className="flex flex-wrap gap-2 items-center">
                            <button
                              className="cursor-pointer font-medium text-primary hover:underline"
                              type="button"
                              onClick={() => inspect(user.id, user.name)}
                            >
                              {user.name}
                            </button>
                            <ContainerStatus row={{ State: user.state }} t={t} />
                            {user.project && (
                              <span className="text-xs text-muted-foreground">
                                {[user.project, user.service].filter(Boolean).join(' / ')}
                              </span>
                            )}
                          </div>
                          {user.mounts.map((mount) => (
                            <div key={mount.destination} className="flex items-center gap-2">
                              <Badge variant="secondary">{mount.rw ? 'rw' : 'ro'}</Badge>
                              <code className="text-xs">{mount.destination}</code>
                              <CopyButton text={mount.destination} size="icon-xs" variant="ghost" />
                            </div>
                          ))}
                        </li>
                      ))}
                    </ul>
                  )
                }
              />
            </>
          )}
          {(d.Created || d.CreatedAt) && (
            <Field label={t('common.created')} value={localDate(d.Created ?? d.CreatedAt)} />
          )}
        </dl>
        {container && (
          <section className="mt-3">
            <h3 className="mb-2 font-medium">{t('containers.resources')}</h3>
            <ContainerLimitsSummary current={d} />
          </section>
        )}
      </TabsContent>
      <TabsContent value="json">
        <pre
          className={cn(
            'overflow-auto rounded-lg bg-zinc-950 p-4 font-mono text-sm leading-5 break-all whitespace-pre-wrap text-zinc-100',
            height,
          )}
        >
          {text}
        </pre>
      </TabsContent>
    </Tabs>
  );
}
