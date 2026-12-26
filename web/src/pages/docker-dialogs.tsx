import { useEffect, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { CopyButton } from '@/components/copy-button';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Switch } from '@/components/ui/switch';
import { api, errorMessage } from '@/lib/api';
import { useI18n } from '@/hooks/use-i18n';

import { agentCall, type AgentTarget } from '@/lib/agent-target';
import { formTitles, type Detail, type Editor, type Operation } from '@/lib/docker';
function detailPath(kind: string, target: string, tail = 200) {
  return '/containers/detail?' + new URLSearchParams({ kind, target, tail: String(tail) });
}

function NetworkFields() {
  const { t } = useI18n();
  const [driver, setDriver] = useState('bridge');
  const [ipv6, setIpv6] = useState(false);
  const [interfaces, setInterfaces] = useState<string[]>([]);
  const parent = driver === 'macvlan' || driver === 'ipvlan';
  useEffect(() => {
    if (!parent) return;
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
  }, [parent]);
  function addressFields(v6: boolean) {
    return (
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="grid gap-1.5">
          {v6 ? 'IPv6' : 'IPv4'} {t('dk.subnet')}
          <Input
            name={v6 ? 'subnet6' : 'subnet'}
            placeholder={v6 ? 'fd00:10::/64' : '172.28.0.0/16'}
          />
        </label>
        <label className="grid gap-1.5">
          {t('dk.gateway')}
          <Input
            name={v6 ? 'gateway6' : 'gateway'}
            placeholder={v6 ? 'fd00:10::1' : '172.28.0.1'}
          />
        </label>
      </div>
    );
  }
  return (
    <>
      <label className="grid gap-1.5">
        {t('containers.driver')}
        <NativeSelect name="driver" value={driver} onChange={(e) => setDriver(e.target.value)}>
          {['bridge', 'macvlan', 'ipvlan', 'overlay'].map((d) => (
            <NativeSelectOption value={d} key={d}>
              {d}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <span className="text-muted-foreground">
          {t(driver === 'overlay' ? 'dk.overlayHelp' : 'dk.subnetHelp')}
        </span>
      </label>
      {parent && (
        <label className="grid gap-1.5">
          {t('dk.parent')}
          <Input
            name="parent"
            required
            list="docker-interfaces"
            placeholder="eth0"
            maxLength={15}
          />
          <datalist id="docker-interfaces">
            {interfaces.map((name) => (
              <option value={name} key={name} />
            ))}
          </datalist>
        </label>
      )}
      {addressFields(false)}
      <div className="flex flex-wrap gap-5">
        <label className="inline-flex items-center gap-2">
          <input
            type="checkbox"
            name="ipv6"
            checked={ipv6}
            onChange={(e) => setIpv6(e.target.checked)}
          />
          IPv6
        </label>
        <label className="inline-flex items-center gap-2">
          <input type="checkbox" name="internal" />
          {t('dk.internal')}
        </label>
      </div>
      {ipv6 && addressFields(true)}
    </>
  );
}

const emptyPort = { host: '', container: '', protocol: 'tcp', public: false };
export function DockerEditor({
  node,
  editor,
  submit,
  close,
  busy,
}: {
  node?: AgentTarget;
  editor: Editor;
  submit: (req: Operation) => Promise<boolean>;
  close: () => void;
  busy: boolean;
}) {
  const { t } = useI18n();
  const { action, target } = editor;
  const creating = action === 'container.create';
  const membership = action === 'network.connect' || action === 'network.disconnect';
  const compose = action === 'compose.save';
  const existing = compose && !!target;
  const [document, setDocument] = useState<{ text: string; revision: string }>();
  const [failure, setFailure] = useState('');
  const [ports, setPorts] = useState([emptyPort]);
  function changePort(index: number, values: Partial<typeof emptyPort>) {
    setPorts((previous) =>
      previous.map((entry, i) => (index === i ? { ...entry, ...values } : entry)),
    );
  }
  const emptyMount = { volume: '', mount: '', readonly: false };
  const [mounts, setMounts] = useState([emptyMount]);
  function changeMount(index: number, values: Partial<typeof emptyMount>) {
    setMounts((items) => items.map((m, i) => (i === index ? { ...m, ...values } : m)));
  }
  const [choices, setChoices] = useState<{
    containers: string[];
    images: string[];
    volumes: string[];
    networks: string[];
  }>({ images: [], networks: [], volumes: [], containers: [] });
  useEffect(() => {
    if ((!creating && !membership) || node) return;
    let active = true;
    const resources = membership
      ? (['containers'] as const)
      : (['images', 'networks', 'volumes'] as const);
    for (const kind of resources) {
      api
        .get<
          Record<
            string,
            {
              Names?: string;
              Networks?: string;
              Name?: string;
              Repository?: string;
              Tag?: string;
            }[]
          >
        >('/containers?kind=' + kind, true)
        .then((res) => {
          if (!active) return;
          const names = (res[kind] ?? []).flatMap((row) => {
            if (kind === 'containers') {
              const attached = row.Networks?.split(',').some((v) => v.trim() === target) ?? false;
              return row.Names && attached === (action === 'network.disconnect') ? [row.Names] : [];
            }
            if (kind === 'images')
              return row.Repository &&
                row.Repository !== '<none>' &&
                row.Tag &&
                row.Tag !== '<none>'
                ? [row.Repository + ':' + row.Tag]
                : [];
            return row.Name && !(kind === 'networks' && row.Name === 'host') ? [row.Name] : [];
          });
          setChoices((old) => ({ ...old, [kind]: [...new Set(names)] }));
        })
        .catch(() => {});
    }
    return () => {
      active = false;
    };
  }, [creating, membership, action, target, node]);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (!existing || !target) return;
    let alive = true;
    type Document = { text: string; revision: string };
    const request = node
      ? agentCall<Document>(node, 'docker.detail', { kind: 'compose', target })
      : api.get<Document>(detailPath('compose', target));
    request
      .then((res) => {
        if (alive) setDocument(res);
      })
      .catch((e: unknown) => {
        if (alive) setFailure(errorMessage(e));
      });
    return () => {
      alive = false;
    };
  }, [existing, target, node]);
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy || saving) return;
    const data = new FormData(e.currentTarget);
    const payload: Operation = {
      action,
      target: target || String(data.get('target') || '').trim(),
    };
    const options: Record<string, string | boolean> = {};
    for (const [key, val] of data.entries()) {
      if (key === 'target' || typeof val !== 'string' || !val.trim()) continue;
      if (action === 'network.create')
        options[key] = ['internal', 'ipv6'].includes(key) ? true : val.trim();
      else if (['memory', 'cpus'].includes(key)) payload[key] = Number(val);
      else payload[key] = key === 'yaml' || key === 'environment' ? val : val.trim();
    }
    if (action === 'network.create') payload.network_options = options;
    if (compose) payload.revision = document?.revision || '';
    if (creating)
      payload.mounts = mounts
        .filter((m) => m.mount || m.volume)
        .map((m) => ({ ...m, volume: m.volume.trim(), mount: m.mount.trim() }));
    if (creating)
      payload.ports = ports
        .filter((p) => p.host && p.container)
        .map((p) => ({ ...p, host: Number(p.host), container: Number(p.container) }));
    setSaving(true);
    try {
      if (await submit(payload)) close();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o && !saving) close();
      }}
    >
      <DialogContent className={compose || creating ? 'max-w-3xl' : 'max-w-xl'}>
        <DialogHeader>
          <DialogTitle>
            {node && node.name + ' · '}
            {existing ? t('common.edit') : t(formTitles[action])}
            {target && (
              <span
                className="block truncate text-xs font-normal text-muted-foreground"
                title={target}
              >
                {target}
              </span>
            )}
          </DialogTitle>
        </DialogHeader>
        <form className="grid min-w-0 gap-4 text-sm" onSubmit={save}>
          {!target && (
            <label className="grid gap-1.5">
              {action === 'image.pull'
                ? t('containers.image')
                : compose
                  ? t('containers.project')
                  : t('common.name')}
              <Input
                autoFocus
                name="target"
                defaultValue={action === 'image.pull' || compose ? editor.value : undefined}
                required
                maxLength={compose ? 100 : 255}
                pattern={compose ? '[a-z0-9][a-z0-9_\\-]*' : undefined}
                placeholder={
                  action === 'image.pull' ? 'nginx:alpine' : compose ? 'my-service' : undefined
                }
              />
            </label>
          )}
          {(creating ||
            action === 'image.tag' ||
            action === 'rename' ||
            (action.startsWith('network.') && action !== 'network.create')) && (
            <label className="grid gap-1.5">
              {creating
                ? t('containers.image')
                : action === 'image.tag'
                  ? t('containers.tag')
                  : action === 'rename'
                    ? t('containers.newName')
                    : t('containers.containerName')}
              <Input
                name="value"
                list={creating ? 'docker-images' : membership ? 'docker-members' : undefined}
                defaultValue={editor.value}
                required
                placeholder={
                  creating ? 'nginx:alpine' : action === 'image.tag' ? 'my-app:1.0' : undefined
                }
              />
            </label>
          )}
          {membership && (
            <datalist id="docker-members">
              {choices.containers.map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
          )}
          {action === 'network.create' && <NetworkFields />}
          {creating && (
            <>
              <fieldset className="grid gap-2 rounded-lg border p-3">
                <legend className="px-1 font-medium">{t('containers.ports')}</legend>
                {ports.map((port, index) => (
                  <div key={index} className="grid gap-2">
                    <div className="grid grid-cols-[1fr_1fr_5.5rem_auto] items-end gap-2">
                      <label className="grid gap-1.5">
                        {t('containers.hostPort')}
                        <Input
                          type="number"
                          min={1}
                          max={65535}
                          required={!!port.container}
                          value={port.host}
                          placeholder="8080"
                          onChange={(e) => changePort(index, { host: e.target.value })}
                        />
                      </label>
                      <label className="grid gap-1.5">
                        {t('containers.port')}
                        <Input
                          type="number"
                          min={1}
                          max={65535}
                          required={!!port.host}
                          value={port.container}
                          placeholder="80"
                          onChange={(e) => changePort(index, { container: e.target.value })}
                        />
                      </label>
                      <NativeSelect
                        aria-label="TCP / UDP"
                        value={port.protocol}
                        onChange={(e) => changePort(index, { protocol: e.target.value })}
                      >
                        <NativeSelectOption value="tcp">TCP</NativeSelectOption>
                        <NativeSelectOption value="udp">UDP</NativeSelectOption>
                      </NativeSelect>
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        aria-label={t('common.delete')}
                        onClick={() =>
                          setPorts(
                            ports.length === 1 ? [emptyPort] : ports.filter((_, i) => index !== i),
                          )
                        }
                      >
                        ×
                      </Button>
                    </div>
                    {port.host && (
                      <label className="flex items-center gap-2">
                        <Switch
                          checked={port.public}
                          onCheckedChange={(value) => changePort(index, { public: value })}
                        />
                        {t('containers.public')}
                      </label>
                    )}
                  </div>
                ))}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={ports.length >= 64}
                  onClick={() => setPorts([...ports, emptyPort])}
                >
                  + {t('containers.addPort')}
                </Button>
              </fieldset>
              <label className="grid gap-1.5">
                {t('containers.environment')}
                <Textarea
                  className="min-h-16 font-mono text-xs"
                  name="environment"
                  maxLength={32768}
                  placeholder="TZ=Asia/Shanghai"
                  autoComplete="off"
                  spellCheck={false}
                />
              </label>
              {Object.entries(choices).map(([key, names]) => (
                <datalist id={'docker-' + key} key={key}>
                  {names.map((name) => (
                    <option value={name} key={name} />
                  ))}
                </datalist>
              ))}
              <fieldset className="min-w-0 space-y-3 rounded-lg border p-3">
                <legend className="px-1 font-medium">{t('containers.volumes')}</legend>
                {mounts.map((item, i) => (
                  <div className="grid items-end gap-2 sm:grid-cols-[1fr_1fr_auto_auto]" key={i}>
                    <label className="grid min-w-0 gap-1.5">
                      {t('containers.volume')}
                      <Input
                        list="docker-volumes"
                        placeholder="app-data"
                        required={!!item.mount}
                        value={item.volume}
                        onChange={(e) => changeMount(i, { volume: e.target.value })}
                      />
                    </label>
                    <label className="grid min-w-0 gap-1.5">
                      {t('containers.mount')}
                      <Input
                        placeholder="/data"
                        required={!!item.volume}
                        value={item.mount}
                        onChange={(e) => changeMount(i, { mount: e.target.value })}
                      />
                    </label>
                    <label className="inline-flex h-control items-center gap-2">
                      <input
                        type="checkbox"
                        className="accent-primary"
                        checked={item.readonly}
                        onChange={(e) => changeMount(i, { readonly: e.target.checked })}
                      />
                      {t('dk.readOnlyMount')}
                    </label>
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={() =>
                        setMounts(
                          mounts.length === 1 ? [emptyMount] : mounts.filter((_, j) => i !== j),
                        )
                      }
                    >
                      {t('common.delete')}
                    </Button>
                  </div>
                ))}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={mounts.length >= 64}
                  onClick={() => setMounts([...mounts, emptyMount])}
                >
                  {t('dk.addMount')}
                </Button>
              </fieldset>
              <label className="grid gap-1.5">
                {t('containers.network')}
                <Input list="docker-networks" name="network" placeholder="bridge" />
              </label>
            </>
          )}
          {(creating || action === 'update') && (
            <>
              <div className="grid gap-3 sm:grid-cols-3">
                <label className="grid gap-1.5">
                  {t('containers.restartPolicy')}
                  <NativeSelect name="restart" defaultValue={creating ? 'unless-stopped' : ''}>
                    {!creating && (
                      <NativeSelectOption value="">{t('containers.unchanged')}</NativeSelectOption>
                    )}
                    {['no', 'always', 'unless-stopped', 'on-failure'].map((v) => (
                      <NativeSelectOption value={v} key={v}>
                        {v}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                </label>
                <label className="grid gap-1.5">
                  {t('containers.cpus')}
                  <Input name="cpus" type="number" min="0.01" max="4096" step="0.01" />
                </label>
                <label className="grid gap-1.5">
                  {t('containers.memory')}
                  <Input name="memory" type="number" min="6" max="16777216" />
                </label>
              </div>
              <p className="text-muted-foreground">
                {creating ? t('containers.defaults') : t('containers.unchanged')}
              </p>
            </>
          )}
          {compose && (
            <>
              <p className="text-muted-foreground">
                {t('containers.yamlHint')} {t('containers.trusted')}
              </p>
              {existing && !document ? (
                <p role="status">{failure || t('common.loading')}</p>
              ) : (
                <Textarea
                  name="yaml"
                  aria-label="compose.yaml"
                  required
                  spellCheck={false}
                  className="min-h-72 font-mono text-sm"
                  defaultValue={document?.text ?? editor.yaml ?? ''}
                  placeholder={
                    'services:\n  web:\n    image: nginx:alpine\n    ports:\n      - "127.0.0.1:8080:80"'
                  }
                />
              )}
            </>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={close} disabled={saving}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={busy || saving || (!!existing && !document)}>
              {saving
                ? t('common.loading')
                : compose || target
                  ? t('common.save')
                  : t('common.confirm')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function DockerDetail({
  node,
  detail,
  close,
}: {
  node?: AgentTarget;
  detail: Detail;
  close: () => void;
}) {
  const { t } = useI18n();
  const { kind, target, name } = detail;
  const [tail, setTail] = useState(200);
  const [live, setLive] = useState(kind === 'stats');
  const [reload, setReload] = useState(0);
  const [text, setText] = useState<string>();
  const [stats, setStats] = useState<Record<string, unknown>>();
  const [failure, setFailure] = useState('');
  const [filter, setFilter] = useState('');
  const [member, setMember] = useState('');
  const [containers, setContainers] = useState<{ id: string; name: string; state: string }[]>([]);
  const isLogs = kind === 'logs' || kind === 'compose_logs';
  useEffect(() => {
    let active = true;
    let timer: number | undefined;
    async function read() {
      try {
        const params = { kind: member ? 'logs' : kind, target: member || target, tail };
        const res = node
          ? await agentCall<Record<string, unknown>>(node, 'docker.detail', params)
          : await api.get<Record<string, unknown>>(
              detailPath(params.kind, params.target, tail),
              true,
            );
        if (!active) return;
        if (kind === 'stats') setStats(res);
        if (kind === 'compose_logs' && !member && Array.isArray(res.containers))
          setContainers(res.containers);
        setText(isLogs ? String(res.text || '') : JSON.stringify(res, null, 2));
        setFailure(String(res.error || ''));
        if (live) timer = window.setTimeout(read, 3000);
      } catch (err) {
        if (active) {
          setFailure(errorMessage(err));
          if (live) timer = window.setTimeout(read, 10000);
        }
      }
    }
    void read();
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [node, kind, isLogs, target, tail, reload, live, member]);
  const lines = text
    ?.split('\n')
    .filter((l) => l.toLowerCase().includes(filter.toLowerCase()))
    .join('\n');
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) close();
      }}
    >
      <DialogContent className="max-w-4xl">
        <DialogHeader>
          <DialogTitle>
            {isLogs
              ? t('containers.logs')
              : kind === 'stats'
                ? t('containers.stats')
                : t('containers.inspect')}{' '}
            / {name}
          </DialogTitle>
        </DialogHeader>
        <div className="flex flex-wrap items-center gap-3">
          {isLogs && (
            <>
              {kind === 'compose_logs' && containers.length > 0 && (
                <NativeSelect
                  wrapperClassName="max-w-full sm:max-w-64"
                  aria-label={t('sysx.allLogs')}
                  value={member}
                  onChange={(e) => {
                    setMember(e.target.value);
                    setText(undefined);
                    setFailure('');
                  }}
                >
                  <NativeSelectOption value="">{t('sysx.allLogs')}</NativeSelectOption>
                  {containers.map((c) => (
                    <NativeSelectOption key={c.id} value={c.id}>
                      {c.name} · {c.state}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              )}
              <Input
                type="search"
                className="max-w-48"
                placeholder={t('containers.logs')}
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              />
              <NativeSelect
                wrapperClassName="w-fit"
                value={tail}
                onChange={(e) => setTail(Number(e.target.value))}
              >
                {[100, 200, 500, 1000, 2000].map((count) => (
                  <NativeSelectOption value={count} key={count}>
                    {t('containers.lines', { count })}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </>
          )}
          {(isLogs || kind === 'stats') && (
            <label className="flex items-center gap-2 text-sm">
              <Switch checked={live} onCheckedChange={setLive} />
              {t('containers.live')}
            </label>
          )}
          <Button variant="outline" className="ml-auto" onClick={() => setReload((r) => r + 1)}>
            {t('common.refresh')}
          </Button>
          {lines && <CopyButton variant="outline" size="default" showLabel text={lines} />}
        </div>
        {failure && (
          <p role="alert" className="text-sm text-destructive">
            {failure}
          </p>
        )}
        {kind === 'stats' && stats ? (
          <dl className="grid gap-3 sm:grid-cols-2">
            {(
              [
                ['CPUPerc', 'CPU'],
                ['MemUsage', t('containers.ram')],
                ['NetIO', t('containers.netIO')],
                ['BlockIO', t('containers.blockIO')],
                ['PIDs', t('containers.pids')],
                ['MemPerc', t('containers.memPct')],
              ] as const
            ).map(([key, label]) => (
              <div key={key} className="rounded-lg border bg-muted/30 p-4">
                <dt className="text-xs text-muted-foreground">{label}</dt>
                <dd className="mt-2 text-lg font-semibold tabular-nums">
                  {String(stats[key] ?? '—')}
                </dd>
              </div>
            ))}
          </dl>
        ) : (
          <pre className="max-h-[58vh] min-h-40 overflow-auto rounded-lg bg-zinc-950 p-4 font-mono text-sm leading-5 break-all whitespace-pre-wrap text-zinc-100">
            {text === undefined ? failure || t('common.loading') : lines || t('common.empty')}
          </pre>
        )}
      </DialogContent>
    </Dialog>
  );
}
