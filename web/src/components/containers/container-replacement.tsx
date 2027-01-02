import { revealInvalidField } from './form-validation';
import { useEffect, useState } from 'react';
import { ArrowRight } from '@phosphor-icons/react';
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
import { Switch } from '@/components/ui/switch';
import { useI18n } from '@/hooks/use-i18n';
import { useConfirm } from '@/hooks/use-confirm';
import { dockerOperation } from '@/lib/docker/forms';
import { errorMessage } from '@/lib/api';
import { dockerDetail, dockerList } from '@/lib/docker/api';
import {
  configurationPatch,
  initialConfig,
  type EditableConfig,
} from '@/lib/docker/reconfiguration';
import type { ContainerTools } from '@/lib/docker/mappings';
import type { DockerOperationProps, DockerTask } from './use-docker-task';
import { DockerTaskStatus } from './docker-task-status';
import { CredentialUsername } from '@/components/common/password-input';
import { ContainerReconfiguration } from './container-reconfiguration';

type Props = DockerOperationProps & {
  target: string;
  edit: boolean;
  tools: ContainerTools;
  task?: DockerTask;
};

export interface ReplacementPlan {
  edits?: EditableConfig;
  name: string;
  image: string;
  image_id: string;
  revision: string;
  running: boolean;
  ports: number;
  mounts: number;
  env: number;
  networks: number;
  restart: string;
}

export function ContainerReplacement(props: Props) {
  const { node, target, pending, close, edit } = props;
  const { t } = useI18n();
  const [plan, setPlan] = useState<ReplacementPlan>();
  const [images, setImages] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    dockerDetail<ReplacementPlan>('replacement', target, node, signal)
      .then((res) => {
        if (signal.aborted) return;
        setPlan(res);
      })
      .catch((err: unknown) => {
        if (!signal.aborted) setError(errorMessage(err));
      });
    dockerList('images', node, signal)
      .then((data) => {
        if (signal.aborted) return;
        setImages(
          (data.images ?? []).flatMap((row) =>
            row.Repository && row.Repository !== '<none>' && row.Tag && row.Tag !== '<none>'
              ? [row.Repository + ':' + row.Tag]
              : [],
          ),
        );
      })
      .catch(() => {
        /* Suggestions are optional. A registry image can be entered directly. */
      });
    return () => controller.abort();
  }, [target, node, attempt]);
  function refresh() {
    setPlan(undefined);
    setError('');
    setAttempt((n) => n + 1);
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) close();
      }}
    >
      <DialogContent
        className="flex max-w-3xl flex-col"
        scrollable={false}
        showCloseButton={!pending}
      >
        <DialogHeader>
          <DialogTitle>{t(edit ? 'containers.reconfigure' : 'containers.replace')}</DialogTitle>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            {node && <Badge variant="outline">{node.name}</Badge>}
            <span className="break-all font-medium">{plan?.name || target.slice(0, 12)}</span>
            {plan && (
              <Badge variant={plan.running ? 'success' : 'secondary'}>
                {t(plan.running ? 'common.running' : 'common.stopped')}
              </Badge>
            )}
          </div>
        </DialogHeader>
        {error ? (
          <div className="grid justify-items-start gap-3">
            <p className="break-words text-sm text-destructive" role="alert">
              {error}
            </p>
            <Button variant="outline" onClick={refresh}>
              {t('containers.retry')}
            </Button>
          </div>
        ) : !plan ? (
          <p role="status">{t('common.loading')}</p>
        ) : (
          <ReplacementForm {...props} plan={plan} images={images} refresh={refresh} />
        )}
      </DialogContent>
    </Dialog>
  );
}

function ReplacementForm({
  edit,
  node,
  target,
  plan,
  tools,
  task,
  pending,
  close,
  submit,
  images,
  refresh,
}: Props & { plan: ReplacementPlan; images: string[]; refresh: () => void }) {
  const { t } = useI18n();
  const [draft, setDraft] = useState(() => initialConfig(plan.edits));
  const confirm = useConfirm();
  const [configure, setConfigure] = useState(edit || !!plan.edits?.needs_ports);
  const [changeImage, setChangeImage] = useState(!edit);
  const [image, setImage] = useState(plan.image);
  const [start, setStart] = useState(false);
  const [pull, setPull] = useState(!/^(?:sha256:)?[a-f0-9]{12,64}$/i.test(plan.image));
  const [submitted, setSubmitted] = useState<number>();
  const current = task && task.id === submitted ? task : undefined;
  const cfg = configure ? plan.edits : undefined;
  const { issue, row, patch } = configurationPatch(cfg, draft, tools, !!node, !changeImage);
  const ready = !issue && (changeImage ? !!image.trim() : !!patch) && !pending;
  return (
    <div className="flex min-h-0 flex-col text-sm">
      <div className="min-h-0 overflow-y-auto overscroll-contain px-1">
        <form
          id="replace-container"
          onInvalidCapture={revealInvalidField}
          onSubmit={async (event) => {
            event.preventDefault();
            if (!ready) return;
            if (cfg && draft.runtime && patch) {
              const { options, endpoint, network } = dockerOperation(
                'container.create',
                target,
                new FormData(event.currentTarget),
              );
              if (
                !(await confirm({
                  title: t('containers.rebuild'),
                  description: t('containers.accessWarning'),
                  typeToConfirm: plan.name,
                  destructive: true,
                }))
              )
                return;
              Object.assign(patch, { options, endpoint, network });
            }
            const ok = await submit(
              {
                action: 'container.replace',
                target,
                value: changeImage ? image.trim() : plan.image,
                revision: plan.revision,
                pull_always: changeImage && pull,
                start_after_replace: !plan.running && start,
                confirm: plan.name,
                ...patch,
              },
              { onQueued: (queued) => setSubmitted(queued.id) },
            );
            if (ok) close();
          }}
        >
          <fieldset disabled={pending} className="grid min-w-0 gap-4 pb-1">
            {cfg && draft.env.some((row) => !row.unset) && <CredentialUsername value={plan.name} />}
            <div className="grid min-w-0 gap-2 rounded-lg border bg-muted/30 p-3">
              <div className="flex flex-wrap items-baseline justify-between gap-x-2">
                <span className="break-all font-mono">{plan.image}</span>
                <code className="text-xs text-muted-foreground" title={plan.image_id}>
                  {plan.image_id.replace('sha256:', '').slice(0, 12)}
                </code>
              </div>
              <dl className="flex flex-wrap gap-x-5 gap-y-1 text-xs">
                {(
                  [
                    ['containers.ports', plan.ports],
                    ['containers.bindings', plan.mounts],
                    ['containers.envCount', plan.env],
                    ['containers.networks', plan.edits?.networks.join(', ') || plan.networks],
                    ['containers.restartPolicy', plan.restart || 'no'],
                  ] as const
                ).map(([key, value]) => (
                  <div key={key} className="flex min-w-0 items-center gap-1.5 break-all">
                    <dt className="text-muted-foreground">{t(key)}</dt>
                    <dd className="font-medium tabular-nums">{value}</dd>
                  </div>
                ))}
              </dl>
            </div>

            {edit && (
              <label className="flex items-center justify-between gap-2">
                {t('containers.replace')}
                <Switch
                  checked={changeImage}
                  onCheckedChange={(value) => {
                    setChangeImage(value);
                  }}
                />
              </label>
            )}
            {changeImage && (
              <>
                <label className="grid min-w-0 gap-1.5">
                  {t('containers.newImage')}
                  <Input
                    required
                    list="replacement-images"
                    value={image}
                    disabled={pending}
                    maxLength={512}
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(e) => setImage(e.target.value)}
                  />
                  <datalist id="replacement-images">
                    {images.map((tag) => (
                      <option key={tag} value={tag} />
                    ))}
                  </datalist>
                </label>
                <label className="flex items-center justify-between gap-2">
                  {t('containers.pullFirst')}
                  <Switch
                    disabled={pending}
                    checked={pull}
                    onCheckedChange={(v) => {
                      setPull(v);
                    }}
                  />
                </label>
              </>
            )}
            {!edit && plan.edits && (
              <label className="flex items-center justify-between gap-2">
                {t('containers.reconfigure')}
                <Switch
                  disabled={plan.edits.needs_ports}
                  checked={configure}
                  onCheckedChange={(value) => {
                    setConfigure(value);
                  }}
                />
              </label>
            )}
            {cfg && (
              <ContainerReconfiguration
                config={cfg}
                draft={draft}
                tools={tools}
                node={node}
                issue={row}
                change={(value) => {
                  setDraft(value);
                }}
              />
            )}
            {!plan.running && (
              <label className="flex items-center justify-between gap-2">
                {t('containers.startReplacement')}
                <Switch
                  disabled={pending}
                  checked={start}
                  onCheckedChange={(v) => {
                    setStart(v);
                  }}
                />
              </label>
            )}
            <div className="grid gap-2 border-l-2 border-amber-500 pl-3 leading-relaxed">
              <p>
                {t(
                  plan.running
                    ? 'containers.cutoverRunning'
                    : start
                      ? 'containers.verifyReplacement'
                      : 'containers.cutoverStopped',
                )}
              </p>
              <p className="text-muted-foreground">
                {t(cfg ? 'containers.rebuildWarning' : 'containers.volumeWarning')}
              </p>
            </div>
          </fieldset>
          {issue && (
            <p className="my-3 break-words text-destructive" role="alert">
              {t(issue)}
            </p>
          )}
          {!changeImage && !patch && !issue && (
            <p className="mt-3 text-sm text-muted-foreground">{t('containers.noChanges')}</p>
          )}
        </form>
        {current && (
          <div className="mt-3">
            <DockerTaskStatus
              task={current}
              rows={[]}
              nodeName={node?.name}
              dismiss={() => setSubmitted(undefined)}
            />
          </div>
        )}
      </div>
      <DialogFooter className="shrink-0">
        {current && !pending && (
          <Button type="button" variant="outline" onClick={refresh}>
            {t('containers.reloadPlan')}
          </Button>
        )}
        <Button type="button" disabled={pending && !current} variant="outline" onClick={close}>
          {t(pending && current ? 'apps.runInBackground' : 'common.cancel')}
        </Button>
        <Button type="submit" form="replace-container" disabled={!ready}>
          {t(pending ? 'common.running' : configure ? 'containers.rebuild' : 'containers.replace')}
          <ArrowRight className="size-4" />
        </Button>
      </DialogFooter>
    </div>
  );
}
