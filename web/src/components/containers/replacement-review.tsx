import { useState } from 'react';
import { Input } from '@/components/ui/input';
import { ArrowRight } from '@phosphor-icons/react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useConfirm } from '@/hooks/use-confirm';
import { useI18n } from '@/hooks/use-i18n';
import type { Replacement } from '@/lib/docker/api';
import type { DockerRow } from '@/lib/docker/resources';
import type { DockerOperationProps } from './use-docker-task';

export function ReplacementReview({
  tickets,
  batch,
  containers,
  node,
  submit,
  pending,
}: Omit<DockerOperationProps, 'close'> & {
  tickets: Replacement[];
  containers: DockerRow[];
  batch: boolean;
}) {
  const confirm = useConfirm();
  const { t } = useI18n();
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState(new Set<string>());
  const present = new Set(containers.map((row) => row.ID));
  const multiple = tickets.length > 1;
  const filter = multiple ? query.trim().toLowerCase() : '';
  const visible = tickets.filter((ticket) =>
    [
      ticket.name,
      ticket.image,
      ticket.original,
      ticket.candidate,
      ticket.volumes?.source,
      ticket.volumes?.destination,
    ].some((value) => value?.toLowerCase().includes(filter)),
  );
  const eligible = (ticket: Replacement) =>
    batch &&
    multiple &&
    !ticket.volumes &&
    ticket.phase === 'ready' &&
    !!ticket.candidate &&
    present.has(ticket.original) &&
    present.has(ticket.candidate);
  const choices = visible.filter(eligible);
  const selected = choices.filter((ticket) => picked.has(ticket.revision));
  const all = choices.length > 0 && choices.length === selected.length;
  const acceptLabel = (ticket: Replacement) =>
    t(ticket.volumes ? 'containers.finishVolume' : 'containers.finish');
  const rollbackLabel = (ticket: Replacement) =>
    t(ticket.phase === 'preparing' ? 'containers.discardStaging' : 'containers.rollback');
  async function resolve(ticket: Replacement, finish: boolean) {
    const label = finish ? acceptLabel(ticket) : rollbackLabel(ticket);
    const ok = await confirm({
      title: [node?.name, label, ticket.name].filter(Boolean).join(' · '),
      description: [
        ticket.volumes &&
          (finish || ticket.phase === 'preparing'
            ? [ticket.volumes.source, '→', ticket.volumes.destination]
            : [ticket.volumes.destination, '→', ticket.volumes.source]
          ).join(' '),
        ticket.volumes && t('containers.retainVolumes'),
        finish && !ticket.running && t('containers.cutoverStopped'),
        t(
          finish
            ? ticket.volumes
              ? 'containers.finishVolumeHint'
              : 'containers.finishHint'
            : ticket.phase === 'preparing'
              ? 'containers.discardStagingHint'
              : ticket.volumes
                ? 'containers.rollbackVolumeHint'
                : 'containers.rollbackHint',
        ),
      ]
        .filter(Boolean)
        .join('\n'),
      typeToConfirm: ticket.name,
      confirmText: label,
      destructive: true,
    });
    if (ok)
      await submit({
        action: finish ? 'container.finish' : 'container.rollback',
        target: ticket.original,
        confirm: ticket.name,
        revision: ticket.revision,
      });
  }
  async function review(finish: boolean) {
    const action = finish ? 'batch.container.finish' : 'batch.container.rollback';
    const label = t(finish ? 'containers.finish' : 'containers.rollback');
    const approved = await confirm({
      title: [node?.name, label, t('dk.batch', { count: selected.length })]
        .filter(Boolean)
        .join(' · '),
      description: [
        t(finish ? 'containers.finishHint' : 'containers.rollbackHint'),
        finish && selected.some((ticket) => !ticket.running) && t('containers.cutoverStopped'),
        t('containers.reviewBatchHint'),
        ...selected.map((ticket) => ticket.name + ' · ' + ticket.image),
      ]
        .filter(Boolean)
        .join('\n'),
      typeToConfirm: String(selected.length),
      confirmText: label,
      destructive: true,
    });
    if (!approved) return;
    await submit(
      {
        action,
        confirm: action,
        target: 'containers',
        targets: selected.map((ticket) => ticket.original),
        updates: Object.fromEntries(
          selected.map(({ original, candidate, name, image, revision }) => [
            original,
            { candidate, name, image, revision },
          ]),
        ),
      },
      { onQueued: () => setPicked(new Set()) },
    );
  }

  return (
    <section aria-label={t('containers.review')} className="border-b bg-muted/30 text-sm">
      {multiple && (
        <div className="flex flex-wrap items-center gap-2 px-card py-2">
          <Input
            type="search"
            className="max-w-56"
            value={query}
            placeholder={t('containers.reviewSearch')}
            aria-label={t('containers.reviewSearch')}
            onChange={(event) => {
              setQuery(event.target.value);
              setPicked(new Set());
            }}
          />
          {choices.length > 0 && (
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                className="size-4 accent-primary"
                disabled={pending || choices.length > 100}
                checked={all}
                ref={(input) => {
                  if (input) input.indeterminate = !!selected.length && !all;
                }}
                onChange={() =>
                  setPicked(new Set(all ? [] : choices.map((ticket) => ticket.revision)))
                }
              />
              {t('containers.selectReady')} ({choices.length})
            </label>
          )}
          {choices.length > 100 && (
            <span className="text-xs text-muted-foreground">{t('containers.batchLimit')}</span>
          )}
          {!!selected.length && (
            <>
              <span className="ml-auto text-xs tabular-nums">
                {t('dk.batch', { count: selected.length })}
              </span>
              <Button
                size="sm"
                disabled={pending}
                variant="outline"
                onClick={() => void review(false)}
              >
                {t('containers.rollback')}
              </Button>
              <Button size="sm" disabled={pending} onClick={() => void review(true)}>
                {t('containers.finish')}
              </Button>
            </>
          )}
        </div>
      )}
      <div className="max-h-[min(38dvh,22rem)] divide-y overflow-y-auto overscroll-contain">
        {!visible.length && (
          <div className="px-card py-4 text-muted-foreground">{t('containers.noMatches')}</div>
        )}
        {visible.map((ticket) => {
          const canRecover = ticket.phase === 'preparing' || present.has(ticket.original);
          const canFinish =
            !!ticket.candidate &&
            present.has(ticket.candidate) &&
            (ticket.phase === 'ready' || ticket.phase === 'finishing');
          return (
            <div className="flex flex-wrap items-center gap-3 px-card py-2.5" key={ticket.revision}>
              {eligible(ticket) && (
                <input
                  type="checkbox"
                  aria-label={ticket.name}
                  className="size-4 accent-primary"
                  disabled={pending || (!picked.has(ticket.revision) && selected.length >= 100)}
                  checked={picked.has(ticket.revision)}
                  onChange={(event) => {
                    const next = new Set(picked);
                    if (event.target.checked) next.add(ticket.revision);
                    else next.delete(ticket.revision);
                    setPicked(next);
                  }}
                />
              )}
              <div className="min-w-0 flex-1 basis-64">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="break-all font-medium">{ticket.name}</span>
                  <Badge variant={ticket.phase === 'ready' ? 'outline' : 'warning'}>
                    {t(ticket.phase === 'ready' ? 'containers.review' : 'containers.recovery')}
                  </Badge>
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-1 break-all text-xs text-muted-foreground">
                  <code title={ticket.original}>{ticket.original.slice(0, 12)}</code>
                  <ArrowRight aria-hidden className="size-3.5 shrink-0" />
                  <span>{ticket.image}</span>
                  {ticket.volumes && (
                    <span className="basis-full break-all text-foreground">
                      {t('containers.switchVolume')} · {ticket.volumes.source} →{' '}
                      {ticket.volumes.destination}
                    </span>
                  )}
                  {ticket.candidate && (
                    <code title={ticket.candidate}>{ticket.candidate.slice(0, 12)}</code>
                  )}
                </div>
              </div>

              {(!selected.length || !eligible(ticket)) && (
                <>
                  {canRecover ? (
                    <Button
                      size="sm"
                      disabled={pending}
                      variant="outline"
                      onClick={() => void resolve(ticket, false)}
                    >
                      {rollbackLabel(ticket)}
                    </Button>
                  ) : (
                    <span className="text-xs text-muted-foreground">
                      {t('containers.originalMissing')}
                    </span>
                  )}
                  {canFinish && (
                    <Button size="sm" disabled={pending} onClick={() => void resolve(ticket, true)}>
                      {acceptLabel(ticket)}
                    </Button>
                  )}
                </>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
