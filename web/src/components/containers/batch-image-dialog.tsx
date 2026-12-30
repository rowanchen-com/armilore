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
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import { useI18n } from '@/hooks/use-i18n';
import { errorMessage } from '@/lib/api';
import { dockerDetail } from '@/lib/docker/api';
import type { DockerRow } from '@/lib/docker/resources';
import type { ReplacementPlan } from './container-replacement';
import type { DockerOperationProps } from './use-docker-task';

const imagePattern = /^[a-z0-9][a-z0-9_./:@-]{0,511}$/i;

import type { Recommendation } from '@/lib/docker/image-check';
type Props = DockerOperationProps & {
  selected: DockerRow[];
  checkedImages?: ReadonlyMap<string, Recommendation>;
  onQueued?: () => void;
};
type Member = Pick<
  ReplacementPlan,
  'name' | 'image' | 'image_id' | 'revision' | 'ports' | 'mounts' | 'running'
> & { id: string };
type Exclusion = { name: string; reason: string };
type Review = { groups: Map<string, Member[]>; excluded: Exclusion[] };

export function BatchImageDialog(props: Props) {
  const { t } = useI18n();
  const { selected, node, close, pending, checkedImages } = props;
  const [review, setReview] = useState<Review>();
  const [checked, setChecked] = useState(0);
  const [revision, retry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    // Bound concurrent inspections. Retain only the identity, revision and
    // counts required by the review, never the full edit payload.
    const outcomes: (Member | Exclusion)[] = [];
    let index = 0;
    let count = 0;
    async function read() {
      while (index < selected.length && !signal.aborted) {
        const i = index++;
        const row = selected[i];
        const id = row.ID;
        const name = row.Names || id || '';
        try {
          if (
            !id ||
            row.Protected ||
            row.ComposeProject ||
            !['running', 'created', 'exited'].includes(row.State ?? '')
          ) {
            outcomes[i] = { name, reason: t('containers.notStandalone') };
          } else {
            const plan = await dockerDetail<ReplacementPlan>('replacement', id, node, signal);
            if (signal.aborted) return;
            const { name: current, image, image_id, revision, ports, mounts, running } = plan;
            const check = checkedImages?.get(id);
            outcomes[i] =
              checkedImages && (check?.image !== image || check.image_id !== image_id)
                ? { name: current, reason: t('containers.imageUnknown') }
                : plan.edits?.needs_ports
                  ? { name: current, reason: t('containers.resolvePorts') }
                  : { id, name: current, image, image_id, revision, ports, mounts, running };
          }
        } catch (err) {
          if (signal.aborted) return;
          outcomes[i] = { name, reason: errorMessage(err) };
        }
        setChecked(++count);
      }
    }
    void Promise.all(Array.from({ length: Math.min(node ? 2 : 4, selected.length) }, read)).then(
      () => {
        if (signal.aborted) return;
        const groups = new Map<string, Member[]>();
        const excluded: Exclusion[] = [];
        for (const item of outcomes) {
          if ('reason' in item) excluded.push(item);
          else {
            const members = groups.get(item.image) ?? [];
            members.push(item);
            groups.set(item.image, members);
          }
        }
        setReview({ groups, excluded });
      },
    );
    return () => controller.abort();
  }, [selected, node, revision, t, checkedImages]);

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) close();
      }}
    >
      <DialogContent
        scrollable={false}
        showCloseButton={!pending}
        className="flex max-h-[90dvh] max-w-3xl flex-col gap-3"
      >
        <DialogHeader>
          <DialogTitle>
            {t('tasks.batchAction', { action: t('containers.replace') })}
            {node && ' · ' + node.name}
          </DialogTitle>
        </DialogHeader>
        {review ? (
          <Selection
            key={[...review.groups.values()]
              .flatMap((items) => items.map((item) => item.id + item.revision))
              .join('/')}
            {...props}
            review={review}
            refresh={() => {
              setReview(undefined);
              setChecked(0);
              retry((n) => n + 1);
            }}
          />
        ) : (
          <div
            className="flex items-center justify-center gap-2 py-10 text-sm tabular-nums"
            role="status"
          >
            <Spinner /> {t('containers.reviewing')} {checked} / {selected.length}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function Selection({
  review,
  checkedImages,
  onQueued,
  refresh,
  pending,
  close,
  submit,
}: Props & { review: Review; refresh: () => void }) {
  const { t } = useI18n();
  const groups = [...review.groups];
  const [skip, setSkip] = useState(new Set<string>());
  const [images, setImages] = useState(
    () => new Map([...(checkedImages?.values() ?? [])].map((item) => [item.image, item.target])),
  );
  const [pull, setPull] = useState(
    () =>
      !!checkedImages || groups.every(([image]) => !/^(?:sha256:)?[a-f0-9]{12,64}$/i.test(image)),
  );
  const [confirmation, confirm] = useState('');
  const target = (image: string) => (images.get(image) ?? image).trim();
  const chosen = groups.flatMap(([, members]) => members.filter((item) => !skip.has(item.id)));
  const valid = chosen.length > 0 && chosen.every((item) => imagePattern.test(target(item.image)));
  const byTarget = new Map<string, string>();
  const conflict =
    checkedImages &&
    chosen.some(({ id, image }) => {
      const check = checkedImages.get(id);
      if (!check || check.target !== target(image)) return true;
      const previous = byTarget.get(check.target);
      byTarget.set(check.target, check.fingerprint.manifest);
      return previous !== undefined && previous !== check.fingerprint.manifest;
    });
  const ready = valid && !conflict && confirmation === String(chosen.length) && !pending;
  function toggle(members: Member[], include: boolean) {
    const next = new Set(skip);
    for (const member of members) {
      if (include) next.delete(member.id);
      else next.add(member.id);
    }
    setSkip(next);
    confirm('');
  }
  function queue() {
    if (!ready) return;
    const updates = Object.fromEntries(
      chosen.map(({ id, name, revision, image }) => [
        id,
        { name, revision, image: target(image), fingerprint: checkedImages?.get(id)?.fingerprint },
      ]),
    );
    void submit(
      {
        action: 'batch.replace',
        confirm: 'batch.replace',
        target: 'containers',
        targets: chosen.map((item) => item.id),
        updates,
        pull_always: pull,
      },
      { onQueued: onQueued ?? close },
    );
  }
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <span className="font-medium">{t('dk.batch', { count: chosen.length })}</span>
        <Button size="xs" variant="outline" disabled={pending} onClick={refresh}>
          {t('common.refresh')}
        </Button>
      </div>
      <div className="min-h-0 space-y-3 overflow-y-auto overscroll-contain p-1 text-sm">
        {review.excluded.length > 0 && (
          <details className="rounded-md border p-3" open={!groups.length}>
            <summary className="cursor-pointer text-warning">
              {t('containers.excluded', { count: review.excluded.length })}
            </summary>
            <ul className="mt-2 space-y-1 text-xs break-words">
              {review.excluded.map(({ name, reason }, i) => (
                <li key={i}>
                  <strong>{name}</strong> · {reason}
                </li>
              ))}
            </ul>
          </details>
        )}
        {groups.map(([image, members]) => {
          const count = members.filter((item) => !skip.has(item.id)).length;
          return (
            <section key={image} className="min-w-0 rounded-lg border">
              <div className="grid items-center gap-2 border-b bg-muted/30 p-3 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1.3fr)]">
                <label className="flex min-w-0 items-center gap-2">
                  <input
                    type="checkbox"
                    className="size-4 shrink-0 accent-primary"
                    disabled={pending}
                    checked={count === members.length}
                    ref={(input) => {
                      if (input) input.indeterminate = count > 0 && count < members.length;
                    }}
                    onChange={(e) => toggle(members, e.target.checked)}
                  />
                  <span className="font-mono text-xs break-all">{image}</span>
                </label>
                <ArrowRight className="hidden size-4 text-muted-foreground sm:block" />
                <Input
                  value={images.get(image) ?? image}
                  readOnly={!!checkedImages}
                  disabled={!count || pending}
                  aria-label={t('containers.newImage') + ' · ' + image}
                  placeholder={t('containers.newImage')}
                  maxLength={512}
                  className="font-mono text-xs"
                  autoComplete="off"
                  aria-invalid={!!count && !imagePattern.test(target(image))}
                  onChange={(e) => {
                    setImages(new Map(images).set(image, e.target.value));
                    confirm('');
                  }}
                />
              </div>
              <div className="divide-y">
                {members.map((item) => (
                  <label
                    key={item.id}
                    className="flex cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 hover:bg-muted/40"
                  >
                    <input
                      type="checkbox"
                      className="size-4 accent-primary"
                      checked={!skip.has(item.id)}
                      disabled={pending}
                      onChange={(e) => toggle([item], e.target.checked)}
                    />
                    <span className="min-w-0 break-all font-medium">{item.name}</span>
                    <Badge dot variant={item.running ? 'success' : 'secondary'}>
                      {t(item.running ? 'apps.status.running' : 'apps.status.stopped')}
                    </Badge>
                    <code className="text-xs text-muted-foreground" title={item.image_id}>
                      {item.image_id.replace('sha256:', '').slice(0, 12)}
                    </code>
                    {checkedImages && (
                      <code
                        className="text-xs"
                        title={checkedImages.get(item.id)?.fingerprint.manifest}
                      >
                        → {checkedImages.get(item.id)?.fingerprint.manifest.slice(7, 19)}
                      </code>
                    )}
                    <span className="ml-auto text-xs text-muted-foreground tabular-nums">
                      {t('containers.ports')} {item.ports} · {t('containers.bindings')}{' '}
                      {item.mounts}
                    </span>
                  </label>
                ))}
              </div>
            </section>
          );
        })}
        {conflict && (
          <p role="alert" className="text-destructive">
            {t('containers.checkConflict')}
          </p>
        )}
        {chosen.length > 0 && !valid && (
          <p role="alert" className="text-destructive">
            {t('containers.invalidImage')}
          </p>
        )}
        {!!groups.length && (
          <>
            <label className="flex items-center justify-between gap-2">
              {t('containers.pullFirst')}
              <Switch
                disabled={pending || !!checkedImages}
                checked={pull}
                onCheckedChange={(v) => {
                  setPull(v);
                  confirm('');
                }}
              />
            </label>
            <div className="grid gap-1 border-l-2 border-amber-500 pl-3 text-xs leading-relaxed">
              {checkedImages && <p>{t('containers.verifiedHint')}</p>}
              <p>{t('containers.batchImageHint')}</p>
              {chosen.some((item) => item.running) && <p>{t('containers.cutoverRunning')}</p>}
              {chosen.some((item) => !item.running) && <p>{t('containers.cutoverStopped')}</p>}
              <p>{t('containers.volumeWarning')}</p>
            </div>
          </>
        )}
      </div>
      <DialogFooter className="flex-wrap items-center">
        {valid && (
          <label className="mr-auto flex items-center gap-2 text-sm">
            {t('common.typeToConfirm', { text: String(chosen.length) })}
            <Input
              value={confirmation}
              onChange={(e) => confirm(e.target.value)}
              disabled={pending}
              autoComplete="off"
              inputMode="numeric"
              className="w-20"
            />
          </label>
        )}
        <Button variant="outline" disabled={pending} onClick={close}>
          {t('common.cancel')}
        </Button>
        <Button disabled={!ready} onClick={queue}>
          {pending && <Spinner />}
          {t('containers.replace')}
        </Button>
      </DialogFooter>
    </>
  );
}
