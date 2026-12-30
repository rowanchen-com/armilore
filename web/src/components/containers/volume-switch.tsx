import { useCallback, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Switch } from '@/components/ui/switch';
import { RefreshButton } from '@/components/common/refresh-button';
import { useI18n } from '@/hooks/use-i18n';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { dockerDetail, dockerList } from '@/lib/docker/api';
import type { ReplacementPlan } from './container-replacement';
import type { InspectData } from './docker-inspect';
import type { DockerOperationProps } from './use-docker-task';

export type VolumeChoice = {
  source: string;
  revision: string;
  restored?: { name: string; snapshot: string };
};
type Props = DockerOperationProps & { choice: VolumeChoice; onQueued: () => void };
type Consumer = NonNullable<InspectData['Consumers']>[number];
type Destination = { name: string; revision: string };
type Inventory = { consumers: Consumer[]; targets: Destination[] };

export function VolumeSwitch(props: Props) {
  const {
    node,
    close,
    pending,
    choice: { source, revision, restored },
  } = props;
  const { t } = useI18n();
  const [data, setData] = useState<Inventory>();
  const read = useCallback(
    async (_: PollFetcher, signal: AbortSignal) => {
      const [list, info] = await Promise.all([
        dockerList('volumes', node, signal),
        dockerDetail<InspectData & { Revision: string }>('volume', source, node, signal),
      ]);
      signal.throwIfAborted();
      if (!list.writable || !list.volume_switch || !list.volumes)
        throw new Error(list.error || t('containers.readOnly'));
      if (
        info.Revision !== revision ||
        !list.volumes.some((v) => v.Name === source && v.Archivable && v.Revision === revision)
      )
        throw new Error(t('containers.volumeChanged'));
      if (!info.Consumers) throw new Error(t('containers.volumeUsageUnknown'));
      if (
        restored &&
        !list.volumes.some(
          (v) =>
            v.Name === restored.name &&
            v.RestoredFrom === restored.snapshot &&
            v.Usage === 0 &&
            v.Archivable &&
            v.Revision,
        )
      )
        throw new Error(restored.name + ' · ' + t('containers.volumeChanged'));
      setData({
        consumers: info.Consumers,
        targets: list.volumes.flatMap((v) =>
          v.Archivable && v.Usage === 0 && v.Name && v.Name !== source && v.Revision
            ? [{ name: v.Name, revision: v.Revision }]
            : [],
        ),
      });
    },
    [node, source, revision, restored, t],
  );
  const { loading, loadError, refresh } = usePolling(read, { pollMs: 0, delayMs: 0 });
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle className="pr-8 break-all">
            {[node?.name, t('containers.switchVolume')].filter(Boolean).join(' · ')}
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-4 text-sm">
          <div className="flex items-center gap-3 border-b pb-3">
            <span className="shrink-0 text-muted-foreground">{t('containers.sourceVolume')}</span>
            <code className="min-w-0 flex-1 break-all">{source}</code>
            <RefreshButton loading={loading || pending} onClick={refresh} />
          </div>
          {loadError ? (
            <p role="alert" className="break-words text-destructive">
              {loadError}
            </p>
          ) : loading || !data ? (
            <p role="status">{t('common.loading')}</p>
          ) : (
            <ChooseMount {...props} data={data} />
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function ChooseMount({ data, ...props }: Props & { data: Inventory }) {
  const { t } = useI18n();
  const { pending, choice } = props;
  const eligible = data.consumers.filter(
    (c) => !c.project && !c.service && ['running', 'created', 'exited'].includes(c.state),
  );
  const [id, setId] = useState(eligible.length === 1 ? eligible[0].id : '');
  const [name, setName] = useState(choice.restored?.name ?? '');
  const container = eligible.find((c) => c.id === id);
  const target = data.targets.find((v) => v.name === name);
  if (!eligible.length) return <p>{t('containers.standaloneOnly')}</p>;
  if (!data.targets.length) return <p>{t('containers.noFreeVolume')}</p>;
  return (
    <>
      <label className="grid gap-1.5">
        {t('containers.containers')}
        <NativeSelect value={id} disabled={pending} onChange={(e) => setId(e.target.value)}>
          <NativeSelectOption value="" disabled>
            —
          </NativeSelectOption>
          {data.consumers.map((c) => (
            <NativeSelectOption key={c.id} value={c.id} disabled={!eligible.includes(c)}>
              {c.name} · {c.project || c.state}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        {eligible.length !== data.consumers.length && (
          <span className="text-xs text-muted-foreground">{t('containers.standaloneOnly')}</span>
        )}
      </label>
      <label className="grid gap-1.5">
        {t('containers.targetVolume')}
        {choice.restored ? (
          <code className="break-all">{choice.restored.name}</code>
        ) : (
          <NativeSelect
            value={target?.name ?? ''}
            disabled={pending}
            onChange={(e) => setName(e.target.value)}
          >
            <NativeSelectOption value="" disabled>
              —
            </NativeSelectOption>
            {data.targets.map((v) => (
              <NativeSelectOption key={v.name} value={v.name}>
                {v.name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        )}
        {name && !target && (
          <span role="alert" className="break-all text-destructive">
            {name} · {t('containers.volumeChanged')}
          </span>
        )}
      </label>
      {container && (
        <Review
          key={[container.id, target?.revision].join(':')}
          {...props}
          container={container}
          target={target}
        />
      )}
    </>
  );
}

function Review({
  node,
  pending,
  close,
  submit,
  onQueued,
  choice,
  container,
  target,
}: Props & { container: Consumer; target?: Destination }) {
  const { t } = useI18n();
  const [plan, setPlan] = useState<ReplacementPlan>();
  const [start, setStart] = useState(false);
  const [confirmation, setConfirmation] = useState('');
  const read = useCallback(
    async (_: PollFetcher, signal: AbortSignal) => {
      const next = await dockerDetail<ReplacementPlan>('replacement', container.id, node, signal);
      signal.throwIfAborted();
      setPlan(next);
    },
    [node, container.id],
  );
  const { loading, loadError } = usePolling(read, { pollMs: 0, delayMs: 0 });
  if (loadError)
    return (
      <p role="alert" className="break-words text-destructive">
        {loadError}
      </p>
    );
  if (loading || !plan) return <p role="status">{t('common.loading')}</p>;
  const paths = plan.edits?.mounts.filter((m) => m.type === 'volume' && m.source === choice.source);
  if (
    plan.name !== container.name ||
    !paths?.length ||
    paths.length !== container.mounts.length ||
    paths.some(
      (m) => !container.mounts.some((c) => c.destination === m.mount && c.rw === !m.readonly),
    )
  )
    return <p role="alert">{t('containers.volumeChanged')}</p>;
  if (plan.edits?.needs_ports) return <p role="alert">{t('containers.resolvePorts')}</p>;
  const allowed = !!target && !pending && confirmation === plan.name;
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (!allowed || !target) return;
        void submit(
          {
            action: 'volume.switch',
            target: container.id,
            confirm: plan.name,
            value: plan.image,
            revision: plan.revision,
            start_after_replace: !plan.running && start,
            volume_swap: {
              source: choice.source,
              source_revision: choice.revision,
              destination: target.name,
              destination_revision: target.revision,
            },
          },
          { onQueued },
        );
      }}
    >
      <div className="divide-y rounded-lg border bg-muted/25 px-3">
        <div className="flex flex-wrap items-center gap-2 py-2">
          <span className="flex-1 break-all">{plan.image}</span>
          <code className="text-xs text-muted-foreground" title={plan.image_id}>
            {plan.image_id.replace('sha256:', '').slice(0, 12)}
          </code>
          <Badge variant={plan.running ? 'success' : 'secondary'}>
            {t(plan.running ? 'common.running' : 'common.stopped')}
          </Badge>
        </div>
        {paths.map((m) => (
          <div key={m.mount} className="flex items-center justify-between gap-2 py-2">
            <code className="break-all">{m.mount}</code>
            <Badge variant="outline">{m.readonly ? 'RO' : 'RW'}</Badge>
          </div>
        ))}
      </div>
      {!plan.running && (
        <label className="flex items-center justify-between gap-2">
          {t('containers.startReplacement')}
          <Switch
            disabled={pending}
            checked={start}
            onCheckedChange={(v) => {
              setStart(v);
              setConfirmation('');
            }}
          />
        </label>
      )}
      <div className="space-y-1 border-l-2 border-amber-500 pl-3 leading-relaxed">
        <p>
          {t(
            plan.running
              ? 'containers.cutoverRunning'
              : start
                ? 'containers.verifyReplacement'
                : 'containers.cutoverStopped',
          )}
        </p>
        <p className="text-muted-foreground">{t('containers.switchVolumeHint')}</p>
      </div>
      {target && (
        <>
          <p className="break-all font-mono">
            {choice.source} → {target.name}
          </p>
          <label className="grid gap-1.5 break-all">
            {t('common.typeToConfirm', { text: plan.name })}
            <Input
              autoComplete="off"
              spellCheck={false}
              disabled={pending}
              value={confirmation}
              onChange={(e) => setConfirmation(e.target.value)}
            />
          </label>
        </>
      )}
      <DialogFooter>
        <Button variant="outline" type="button" onClick={close}>
          {t('common.cancel')}
        </Button>
        <Button type="submit" disabled={!allowed}>
          {t('containers.switchVolume')}
        </Button>
      </DialogFooter>
    </form>
  );
}
