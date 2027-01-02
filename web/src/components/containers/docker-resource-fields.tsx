import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import type { MessageKey } from '@/lib/i18n';
import { OptionSection } from './container-options';
import { emptyPool, poolIssues, endpointIssue, type AddressDraft } from '@/lib/docker/addressing';
import type { NetworkPool } from '@/lib/docker/resources';

function Pairs({
  name,
  label,
  placeholder,
}: {
  name: string;
  label: MessageKey;
  placeholder: string;
}) {
  const { t } = useI18n();
  return (
    <label className="grid gap-1.5 text-sm font-medium">
      {t(label)}
      <Textarea
        name={name}
        spellCheck={false}
        placeholder={placeholder}
        className="min-h-16 font-mono text-xs"
      />
      <span className="text-xs font-normal text-muted-foreground">{t('containers.pairLines')}</span>
    </label>
  );
}

function Labels() {
  return (
    <Pairs label="containers.netLabels" name="labels" placeholder="org.example.env=production" />
  );
}

export function EndpointFields({ network, pools }: { network?: string; pools?: NetworkPool[] }) {
  const { t } = useI18n();
  const [draft, setDraft] = useState({ ip: '', ip6: '' });
  const message = (value: string, v6: boolean) => {
    const issue = endpointIssue(value, v6, pools);
    return issue ? <span className="text-xs text-destructive">{t(issue)}</span> : null;
  };
  if (!network || ['bridge', 'none', 'host'].includes(network.trim())) return null;
  return (
    <OptionSection title={t('containers.fixedAddress')}>
      {pools?.length ? (
        <p className="text-xs text-muted-foreground tabular-nums wrap-anywhere">
          {pools.map((pool, index) => (
            <span key={index} className="block">
              {t('dk.subnet')} {pool.Subnet || '—'} · {t('dk.gateway')} {pool.Gateway || '—'} ·{' '}
              {t('containers.pool')} {pool.IPRange || '—'}
            </span>
          ))}
        </p>
      ) : null}
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="grid gap-1.5 text-sm font-medium">
          IPv4
          <Input
            name="endpoint.ip"
            placeholder="172.28.0.10"
            value={draft.ip}
            aria-invalid={!!endpointIssue(draft.ip, false, pools)}
            onChange={(e) => setDraft((old) => ({ ...old, ip: e.target.value }))}
          />
          {message(draft.ip, false)}
        </label>
        <label className="grid gap-1.5 text-sm font-medium">
          IPv6
          <Input
            name="endpoint.ip6"
            placeholder="fd00:10::10"
            value={draft.ip6}
            aria-invalid={!!endpointIssue(draft.ip6, true, pools)}
            onChange={(e) => setDraft((old) => ({ ...old, ip6: e.target.value }))}
          />
          {message(draft.ip6, true)}
        </label>
      </div>
      <label className="grid gap-1.5 text-sm font-medium">
        {t('containers.aliases')}
        <Textarea
          name="endpoint.aliases"
          className="min-h-16 font-mono text-xs"
          spellCheck={false}
        />
      </label>
    </OptionSection>
  );
}

export function VolumeFields() {
  const { t } = useI18n();
  const [kind, setKind] = useState('local');
  return (
    <>
      <label className="grid gap-1.5 text-sm font-medium">
        {t('containers.volumeType')}
        <NativeSelect name="kind" value={kind} onChange={(e) => setKind(e.target.value)}>
          <NativeSelectOption value="local">{t('containers.localVolume')}</NativeSelectOption>
          <NativeSelectOption value="nfs">NFS</NativeSelectOption>
          <NativeSelectOption value="nfs4">NFSv4</NativeSelectOption>
          <NativeSelectOption value="cifs">CIFS / SMB</NativeSelectOption>
          <NativeSelectOption value="tmpfs">tmpfs</NativeSelectOption>
        </NativeSelect>
      </label>
      {kind === 'tmpfs' && (
        <label className="grid gap-1.5 text-sm font-medium">
          {t('containers.memory')}
          <Input name="size" required type="number" min={1} max={16777216} defaultValue={256} />
          <span className="text-xs font-normal text-muted-foreground">
            {t('containers.tmpfsNote')}
          </span>
        </label>
      )}
      {kind === 'cifs' && (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="grid gap-1.5 text-sm font-medium">
              SMB · IPv4
              <Input name="address" required placeholder="192.168.1.10" />
            </label>
            <label className="grid gap-1.5 text-sm font-medium">
              {t('common.name')}
              <Input name="export" required placeholder="share" maxLength={255} />
            </label>
          </div>
          <label className="grid gap-1.5 text-sm font-medium">
            {t('containers.cifsOptions')}
            <Input
              name="mount_options"
              maxLength={512}
              placeholder="ro,vers=3.1.1,uid=1000,gid=1000"
            />
          </label>
        </>
      )}
      {(kind === 'nfs' || kind === 'nfs4') && (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="grid gap-1.5 text-sm font-medium">
              {t('containers.nfsServer')}
              <Input required name="address" placeholder="192.168.1.10" />
            </label>
            <label className="grid gap-1.5 text-sm font-medium">
              {t('containers.nfsExport')}
              <Input required name="export" pattern="/.*" placeholder="/exports/data" />
            </label>
          </div>
          <label className="grid gap-1.5 text-sm font-medium">
            {t('containers.nfsOptions')}
            <Input name="mount_options" maxLength={1024} placeholder="rw,hard,timeo=600" />
          </label>
        </>
      )}
      <OptionSection title={t('containers.netLabels')}>
        <Labels />
      </OptionSection>
    </>
  );
}

export function NetworkFields({ remoteInterfaces }: { remoteInterfaces?: string[] }) {
  const { t } = useI18n();
  const [driver, setDriver] = useState('bridge');
  const [ipv6, setIpv6] = useState(false);
  const [interfaces, setInterfaces] = useState<string[]>([]);
  const [ipv4, setIpv4] = useState<AddressDraft>(emptyPool);
  const [ipv6Draft, setIpv6Draft] = useState<AddressDraft>(emptyPool);
  const parent = driver === 'macvlan' || driver === 'ipvlan';
  useEffect(() => {
    if (!parent || remoteInterfaces) return;
    let active = true;
    api
      .get<{ networks: { name: string }[] }>('/system/info', true)
      .then((snap) => {
        if (active) setInterfaces(snap.networks.map((n) => n.name).filter((name) => name !== 'lo'));
      })
      .catch((err) => {
        if (active) toast.error(errorMessage(err));
      });
    return () => {
      active = false;
    };
  }, [parent, remoteInterfaces]);
  function addressFields(v6: boolean) {
    const draft = v6 ? ipv6Draft : ipv4;
    const update = (patch: Partial<AddressDraft>) => {
      if (v6) setIpv6Draft((old) => ({ ...old, ...patch }));
      else setIpv4((old) => ({ ...old, ...patch }));
    };
    const issues = poolIssues(draft, v6);
    const issue = (field: keyof AddressDraft) =>
      issues[field] ? <span className="text-xs text-destructive">{t(issues[field]!)}</span> : null;
    return (
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="grid gap-1.5 text-sm font-medium">
          {v6 ? 'IPv6' : 'IPv4'} {t('dk.subnet')}
          <Input
            name={v6 ? 'subnet6' : 'subnet'}
            placeholder={v6 ? 'fd00:10::/64' : '172.28.0.0/16'}
            value={draft.subnet}
            aria-invalid={!!issues.subnet}
            onChange={(e) => update({ subnet: e.target.value })}
          />
          {issue('subnet')}
        </label>
        <label className="grid gap-1.5 text-sm font-medium">
          {t('dk.gateway')}
          <Input
            name={v6 ? 'gateway6' : 'gateway'}
            placeholder={v6 ? 'fd00:10::1' : '172.28.0.1'}
            value={draft.gateway}
            aria-invalid={!!issues.gateway}
            onChange={(e) => update({ gateway: e.target.value })}
          />
          {issue('gateway')}
        </label>
        <label className="grid gap-1.5 text-sm font-medium">
          {t('containers.pool')}
          <Input
            name={v6 ? 'range6' : 'range'}
            placeholder={v6 ? 'fd00:10::100/120' : '172.28.1.0/24'}
            value={draft.range}
            aria-invalid={!!issues.range}
            onChange={(e) => update({ range: e.target.value })}
          />
          {issue('range')}
        </label>
      </div>
    );
  }
  return (
    <>
      <label className="grid gap-1.5 text-sm font-medium">
        {t('containers.driver')}
        <NativeSelect name="driver" value={driver} onChange={(e) => setDriver(e.target.value)}>
          {['bridge', 'macvlan', 'ipvlan', 'overlay'].map((d) => (
            <NativeSelectOption value={d} key={d}>
              {d}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <span className="text-xs font-normal text-muted-foreground">
          {t(driver === 'overlay' ? 'dk.overlayHelp' : 'dk.subnetHelp')}
        </span>
      </label>
      {parent && (
        <label className="grid gap-1.5 text-sm font-medium">
          {t('dk.parent')}
          <Input
            name="parent"
            required
            list="docker-interfaces"
            placeholder="eth0"
            maxLength={15}
          />
          <datalist id="docker-interfaces">
            {(remoteInterfaces ?? interfaces).map((name) => (
              <option value={name} key={name} />
            ))}
          </datalist>
        </label>
      )}
      {addressFields(false)}
      <div className="flex flex-wrap gap-5 rounded-md border border-border/70 bg-muted/20 px-3.5 py-2.5">
        <label className="inline-flex cursor-pointer items-center gap-2 text-sm font-medium select-none">
          <input
            type="checkbox"
            className="size-4 shrink-0 accent-primary"
            name="ipv6"
            checked={ipv6}
            onChange={(e) => setIpv6(e.target.checked)}
          />
          IPv6
        </label>
        <label className="inline-flex cursor-pointer items-center gap-2 text-sm font-medium select-none">
          <input type="checkbox" className="size-4 shrink-0 accent-primary" name="internal" />
          {t('dk.internal')}
        </label>
      </div>
      {ipv6 && addressFields(true)}
      <OptionSection
        title={
          t('containers.reserved') +
          ' · ' +
          t('containers.netOptions') +
          ' · ' +
          t('containers.netLabels')
        }
      >
        <Pairs label="containers.reserved" name="reserved" placeholder="router=172.28.0.2" />
        <Pairs
          label="containers.netOptions"
          name="options"
          placeholder={driver === 'bridge' ? 'com.docker.network.driver.mtu=1500' : 'KEY=value'}
        />
        <Labels />
      </OptionSection>
    </>
  );
}
