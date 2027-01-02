import { revealInvalidField } from './form-validation';
import { ContainerLimitsSummary } from './container-limits';
import type { InspectData } from './docker-inspect';
import { useEffect, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { FormSection } from '@/components/common/form-section';
import { CancelTask } from '@/components/tasks/task-actions';
import type { DockerTask } from './use-docker-task';
import { ImageTransfer } from './image-transfer';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { ImagePlatform } from './image-platform';
import { ImagePullFields } from './image-dialog';
import { ContainerMappings } from './container-mappings';
import { mappingPayload, type MappingDraft, type ContainerTools } from '@/lib/docker/mappings';
import type { AgentTarget } from '@/lib/agent-target';
import { dockerList, dockerDetail } from '@/lib/docker/api';
import type { DockerRow } from '@/lib/docker/resources';
import { dockerOperation, formTitles, type Editor, type Operation } from '@/lib/docker/forms';
import { NetworkFields, VolumeFields, EndpointFields } from './docker-resource-fields';
import { endpointIssue, poolIssues, type AddressDraft } from '@/lib/docker/addressing';
import { errorMessage } from '@/lib/api';
import { useConfirm } from '@/hooks/use-confirm';
import { useI18n } from '@/hooks/use-i18n';
import { OptionSection, ResourceFields, HealthFields, StartupFields } from './container-options';

export function DockerEditor({
  task,
  node,
  tools,
  interfaces,
  editor,
  submit,
  close,
  busy,
}: {
  task?: DockerTask;
  node?: AgentTarget;
  tools?: ContainerTools;
  interfaces?: string[];
  editor: Editor;
  submit: (req: Operation) => Promise<boolean>;
  close: () => void;
  busy: boolean;
}) {
  const { t } = useI18n();
  const { action, target } = editor;
  const creating = action === 'container.create';
  const membership = action === 'network.connect' || action === 'network.disconnect';
  const [networkChoice, setNetwork] = useState<string>();
  const [networks, setNetworks] = useState<DockerRow[]>([]);
  const network = networkChoice ?? networks.find((item) => item.PanelNetwork)?.Name ?? '';
  const selectedNetworkName = action === 'network.connect' ? (target ?? '') : network;
  const activeNetwork = networks.find((item) => item.Name === selectedNetworkName.trim());
  const [image, setImage] = useState(editor.value ?? '');
  const [mappings, setMappings] = useState<MappingDraft>({
    ports: [],
    mounts: [],
    publishAll: false,
  });
  const isolated = network.trim() === 'none';
  const [validate, setValidate] = useState(false);
  const mapped = mappingPayload(mappings, tools, !!node, isolated);
  const [choices, setChoices] = useState<{
    containers: string[];
    images: string[];
    volumes: string[];
  }>({ images: [], volumes: [], containers: [] });
  useEffect(() => {
    if (!creating && !membership) return;
    const controller = new AbortController();
    const resources = membership
      ? (['containers', 'networks'] as const)
      : (['images', 'networks', 'volumes'] as const);
    for (const kind of resources) {
      dockerList(kind, node, controller.signal)
        .then((res) => {
          if (controller.signal.aborted) return;
          if (!res.available) throw new Error(res.error || t('containers.dockerUnavailable'));
          if (kind === 'networks') {
            setNetworks((res.networks ?? []).filter((item) => item.Name && item.Name !== 'host'));
            return;
          }
          const names = (res[kind] ?? []).flatMap((row) => {
            if (kind === 'containers') {
              const attached = row.Networks?.split(',').some((v) => v.trim() === target) ?? false;
              return !row.Protected && row.Names && attached === (action === 'network.disconnect')
                ? [row.Names]
                : [];
            }
            if (kind === 'images')
              return row.Repository &&
                row.Repository !== '<none>' &&
                row.Tag &&
                row.Tag !== '<none>'
                ? [row.Repository + ':' + row.Tag]
                : [];
            return row.Name ? [row.Name] : [];
          });
          setChoices((old) => ({ ...old, [kind]: [...new Set(names)] }));
        })
        .catch((err) => {
          if (!controller.signal.aborted) toast.error(errorMessage(err), { id: 'docker-choices' });
        });
    }
    return () => controller.abort();
  }, [creating, membership, action, target, node, t]);
  const reference = image.trim();
  const localImage =
    creating && reference
      ? (choices.images.find((name) => name === reference || name === reference + ':latest') ??
        (editor.value === reference ? reference : ''))
      : '';
  const [saving, setSaving] = useState(false);
  const running =
    saving &&
    (creating || action === 'image.pull') &&
    task?.status === 'running' &&
    task.action === action;
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy || saving) return;
    const form = e.currentTarget;
    const data = new FormData(form);
    const payload = dockerOperation(action, target, data);
    if (action === 'network.create') {
      const addressDraft = (suffix: '' | '6'): AddressDraft => ({
        subnet: String(data.get(suffix ? 'subnet6' : 'subnet') ?? ''),
        gateway: String(data.get(suffix ? 'gateway6' : 'gateway') ?? ''),
        range: String(data.get(suffix ? 'range6' : 'range') ?? ''),
      });
      const reject = (name: string, suffix: '' | '6', issueField: keyof AddressDraft) => {
        const message = poolIssues(addressDraft(suffix), suffix === '6')[issueField];
        if (!message) return false;
        toast.error(t(message));
        const element = form.elements.namedItem(name) as HTMLInputElement | null;
        element?.scrollIntoView({ block: 'nearest' });
        element?.focus({ preventScroll: true });
        return true;
      };
      if (
        reject('subnet', '', 'subnet') ||
        reject('gateway', '', 'gateway') ||
        reject('range', '', 'range')
      ) {
        return;
      }
      if (data.get('ipv6') === 'on') {
        if (
          reject('subnet6', '6', 'subnet') ||
          reject('gateway6', '6', 'gateway') ||
          reject('range6', '6', 'range')
        ) {
          return;
        }
      }
    }
    const customNetwork =
      Boolean(selectedNetworkName.trim()) &&
      !['bridge', 'none', 'host'].includes(selectedNetworkName.trim());
    if (action === 'network.connect' || (creating && customNetwork)) {
      const reject = (name: 'endpoint.ip' | 'endpoint.ip6', v6: boolean) => {
        const issue = endpointIssue(String(data.get(name) ?? ''), v6, activeNetwork?.IPAM);
        if (!issue) return false;
        toast.error(t(issue));
        const field = form.elements.namedItem(name) as HTMLInputElement | null;
        const section = field?.closest('details');
        if (section) section.open = true;
        field?.scrollIntoView({ block: 'nearest' });
        field?.focus({ preventScroll: true });
        return true;
      };
      if (reject('endpoint.ip', false) || reject('endpoint.ip6', true)) return;
    }
    if (action === 'update' && Object.keys(payload).length === 2) {
      toast.info(t('containers.unchanged'));
      return;
    }
    if (creating) {
      if ('issue' in mapped) {
        setValidate(true);
        const row = form.querySelector<HTMLElement>('[data-mapping="' + mapped.issue.id + '"]');
        const section = row?.closest('details');
        if (section) section.open = true;
        row?.scrollIntoView({ block: 'nearest' });
        row?.querySelector('input')?.focus({ preventScroll: true });
        return;
      }
      Object.assign(payload, mapped.value);
      const elevated =
        data.has('opt.privileged') ||
        String(data.get('opt.cap_add') ?? '').trim() ||
        String(data.get('opt.devices') ?? '').trim();
      if (
        elevated &&
        !(await confirm({
          title: t('containers.privileged'),
          description: t('containers.accessWarning'),
          destructive: true,
          typeToConfirm: payload.target,
        }))
      )
        return;
      if (elevated) payload.confirm = payload.target;
    }
    setSaving(true);
    try {
      if ((await submit(payload)) && form.isConnected) close();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }
  const confirm = useConfirm();
  const [dirty, setDirty] = useState(false);

  async function requestClose() {
    if (saving && !running) return;
    if (dirty && !running) {
      const ok = await confirm({
        title: t('fs.discard'),
        confirmText: t('common.confirm'),
        destructive: true,
      });
      if (!ok) return;
    }
    close();
  }

  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) void requestClose();
      }}
    >
      <DialogContent
        drawer
        allowOutsideInteraction={!saving && !busy}
        showCloseButton={!saving || running}
        className={creating ? 'max-w-3xl' : 'max-w-xl'}
      >
        <DialogHeader>
          <DialogTitle>
            {node && node.name + ' · '}
            {t(formTitles[action])}
            {target && (
              <span
                className="block truncate text-xs font-normal text-muted-foreground"
                title={target}
              >
                {editor.name || target}
              </span>
            )}
          </DialogTitle>
        </DialogHeader>
        <form
          className="flex min-h-0 flex-1 flex-col text-sm"
          onChangeCapture={() => setDirty(true)}
          onInputCapture={() => setDirty(true)}
          onSubmit={save}
          onInvalidCapture={revealInvalidField}
        >
          <DialogBody>
            <fieldset disabled={saving} className="grid min-w-0 gap-4">
              {creating ? (
                <FormSection>
                  <div className="grid min-w-0 gap-4 sm:grid-cols-2">
                    <label className="grid min-w-0 gap-1.5 text-sm font-medium">
                      {t('common.name')}
                      <Input
                        autoFocus
                        name="target"
                        required
                        pattern="\s*[A-Za-z0-9][A-Za-z0-9_.\-]+\s*"
                        maxLength={255}
                      />
                    </label>
                    <label className="grid min-w-0 gap-1.5 text-sm font-medium">
                      {t('containers.image')}
                      <Input
                        name="value"
                        list="docker-images"
                        defaultValue={editor.value}
                        onChange={(event) => setImage(event.target.value)}
                        required
                        maxLength={512}
                        pattern="\s*[A-Za-z0-9][A-Za-z0-9_.\-\/:@]*\s*"
                        placeholder="nginx:alpine"
                      />
                    </label>
                  </div>
                  <ImagePlatform />
                </FormSection>
              ) : (
                <>
                  {!target &&
                    (action === 'image.pull' ? (
                      <ImagePullFields local={!node} initial={editor.value} />
                    ) : (
                      <label className="grid gap-1.5 text-sm font-medium">
                        {t('common.name')}
                        <Input autoFocus name="target" required maxLength={255} />
                      </label>
                    ))}
                  {action === 'image.pull' && <ImagePlatform />}
                  {running && action === 'image.pull' && <ImageTransfer output={task.output} />}
                  {(action === 'image.tag' ||
                    action === 'rename' ||
                    (action.startsWith('network.') && action !== 'network.create')) && (
                    <label className="grid gap-1.5 text-sm font-medium">
                      {action === 'image.tag'
                        ? t('containers.tag')
                        : action === 'rename'
                          ? t('containers.newName')
                          : t('containers.containerName')}
                      <Input
                        autoFocus={Boolean(target)}
                        name="value"
                        list={membership ? 'docker-members' : undefined}
                        defaultValue={editor.value}
                        required
                        placeholder={action === 'image.tag' ? 'my-app:1.0' : undefined}
                      />
                    </label>
                  )}
                </>
              )}
              {membership && (
                <datalist id="docker-members">
                  {choices.containers.map((name) => (
                    <option key={name} value={name} />
                  ))}
                </datalist>
              )}
              {action === 'volume.create' && <VolumeFields />}
              {action === 'network.connect' && (
                <EndpointFields network={target} pools={activeNetwork?.IPAM} />
              )}
              {action === 'network.create' && (
                <NetworkFields remoteInterfaces={node ? (interfaces ?? []) : undefined} />
              )}
              {creating && (
                <>
                  <ContainerMappings
                    draft={mappings}
                    onChange={(next) => {
                      setMappings(next);
                      setDirty(true);
                    }}
                    tools={tools}
                    node={node}
                    image={localImage}
                    isolated={isolated}
                    issue={validate && 'issue' in mapped ? mapped.issue : undefined}
                  />
                  {Object.entries(choices).map(([key, names]) => (
                    <datalist id={'docker-' + key} key={key}>
                      {names.map((name) => (
                        <option value={name} key={name} />
                      ))}
                    </datalist>
                  ))}
                  <OptionSection
                    title={t('containers.networks')}
                    summary={network || 'armilore-network'}
                    open
                  >
                    <div className="grid gap-2">
                      <label className="grid gap-1.5 text-sm font-medium">
                        {t('containers.network')}
                        <Input
                          list="docker-networks"
                          name="network"
                          maxLength={255}
                          pattern="\s*(?!host\s*$)[A-Za-z0-9][A-Za-z0-9_.\-]*\s*"
                          value={network}
                          onChange={(e) => setNetwork(e.target.value)}
                          placeholder="armilore-network"
                        />
                        <datalist id="docker-networks">
                          {networks.map((item) => (
                            <option key={item.ID} value={item.Name}>
                              {item.IPAM?.map((pool) => pool.Subnet).join(' · ') || item.Driver}
                            </option>
                          ))}
                        </datalist>
                      </label>
                      {activeNetwork?.IPAM?.length ? (
                        <p className="rounded-md bg-muted/40 px-3 py-2 text-xs text-muted-foreground tabular-nums">
                          {activeNetwork.IPAM.map((pool, index) => (
                            <span key={index} className="block wrap-anywhere">
                              {t('dk.subnet')} {pool.Subnet || '—'} · {t('dk.gateway')}{' '}
                              {pool.Gateway || '—'} · {t('containers.pool')} {pool.IPRange || '—'}
                            </span>
                          ))}
                        </p>
                      ) : null}
                    </div>
                    <EndpointFields key={network} network={network} pools={activeNetwork?.IPAM} />
                    {tools && (
                      <label className="grid min-w-0 gap-1.5 text-sm font-medium">
                        {t('containers.extraHosts')}
                        <Textarea
                          name="opt.extra_hosts"
                          className="min-h-16 font-mono text-xs"
                          spellCheck={false}
                          placeholder={
                            'api.internal=192.168.1.10\nhost.docker.internal=host-gateway'
                          }
                        />
                      </label>
                    )}
                    <label className="grid gap-1.5 text-sm font-medium">
                      {t('containers.dns')}
                      <Textarea
                        name="opt.dns"
                        disabled={isolated}
                        className="min-h-16 font-mono text-xs"
                        spellCheck={false}
                      />
                    </label>
                  </OptionSection>
                  <OptionSection title={t('containers.envLabels')}>
                    <label className="grid gap-1.5 text-sm font-medium">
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
                    <label className="grid gap-1.5 text-sm font-medium">
                      {t('containers.labels')}
                      <Textarea
                        name="opt.labels"
                        spellCheck={false}
                        placeholder="org.example.service=web"
                        className="min-h-16 font-mono text-xs"
                      />
                    </label>
                  </OptionSection>
                  <StartupFields tools={tools} />
                </>
              )}
              {action === 'update' && target && (
                <UpdateFields target={target} node={node} tools={tools} />
              )}
              {creating && <ResourceFields creating tools={tools} />}
              {creating && <HealthFields />}
            </fieldset>
          </DialogBody>
          <DialogFooter className="bg-muted/20">
            {running ? (
              <>
                {creating && (
                  <span className="mr-auto text-sm text-muted-foreground" role="status">
                    {t('containers.task')} #{task.id} · {t('common.running')}
                  </span>
                )}
                {task.cancellable && !task.cancelling && <CancelTask id={task.id} />}
                <Button type="button" onClick={close}>
                  {t('apps.runInBackground')}
                </Button>
              </>
            ) : (
              <>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => void requestClose()}
                  disabled={saving}
                >
                  {t('common.cancel')}
                </Button>
                <Button type="submit" disabled={busy || saving}>
                  {saving ? t('common.loading') : target ? t('common.save') : t('common.confirm')}
                </Button>
              </>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function UpdateFields({
  target,
  node,
  tools,
}: {
  target: string;
  node?: AgentTarget;
  tools: ContainerTools;
}) {
  const { t } = useI18n();
  const [current, setCurrent] = useState<InspectData>();
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    dockerDetail<InspectData>('inspect', target, node, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) setCurrent(res);
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) setError(errorMessage(err));
      });
    return () => controller.abort();
  }, [target, node]);
  if (!current && !error) return <p role="status">{t('common.loading')}</p>;
  return (
    <>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {current && <ContainerLimitsSummary current={current} />}
      <ResourceFields creating={false} tools={tools} current={current} />
    </>
  );
}
