import { useCallback, useState, type FormEvent } from 'react';
import { ArrowRight, Package, WarningCircle } from '@phosphor-icons/react';
import { NativeInput } from '@/components/ui/native-input';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { useI18n } from '@/hooks/use-i18n';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { dockerDetail, detailPath } from '@/lib/docker/api';
import { dockerState } from '@/lib/docker/resources';
import { ImageArchiveFields } from './image-archive-fields';
import type { DockerOperationProps } from './use-docker-task';

type Source = {
  image: string;
  name: string;
  revision: string;
  state: string;
  mounts: string[];
  variables: number;
};

type Props = DockerOperationProps & { target: string; backup?: string; queued: () => void };

export function ContainerCommit({ target, backup, node, pending, submit, close, queued }: Props) {
  const { t } = useI18n();
  const [source, setSource] = useState<Source>();
  const [reference, setReference] = useState('');
  const [verified, setVerified] = useState<{ tag: string; available: boolean }>();
  const [archive, setArchive] = useState(false);
  const [path, setPath] = useState('');
  const [pause, setPause] = useState(true);
  const [acknowledged, setAcknowledged] = useState(false);
  const read = useCallback(
    async (get: PollFetcher, signal: AbortSignal) => {
      const next = node
        ? await dockerDetail<Source>('commit_preview', target, node, signal)
        : await get<Source>(detailPath('commit_preview', target));
      if (signal.aborted) return;
      setSource(next);
      setAcknowledged(false);
    },
    [node, target],
  );
  const { loadError, refresh } = usePolling(read, { pollMs: 0 });
  const tag = reference.trim();
  const candidate = /^[a-z0-9][a-z0-9./_:-]*:[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$/.test(tag)
    ? tag
    : '';
  const check = useCallback(
    async (get: PollFetcher, signal: AbortSignal) => {
      if (!candidate) return;
      const opts = { image_tag: candidate };
      const response = node
        ? await dockerDetail<{ available: boolean }>('commit_preview', target, node, signal, opts)
        : await get<{ available: boolean }>(detailPath('commit_preview', target, opts));
      if (!signal.aborted) setVerified({ tag: candidate, available: response.available });
    },
    [node, target, candidate],
  );
  const { loadError: tagError, refresh: checkAgain } = usePolling(check, {
    pollMs: 0,
    delayMs: 450,
  });
  const checked = candidate && verified?.tag === candidate ? verified : undefined;
  const ready = source && !loadError && !tagError && checked?.available && acknowledged && !pending;
  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!ready || !source) return;
    const form = new FormData(e.currentTarget);
    const field = (key: string) => String(form.get(key) ?? '').trim();
    await submit(
      {
        action: 'container.commit',
        target,
        confirm: source.name,
        value: tag,
        revision: source.revision,
        image_options: {
          author: field('author'),
          comment: field('comment'),
          pause: source.state === 'running' && pause,
          path: archive ? path : '',
          filename: archive ? field('filename') : '',
        },
      },
      {
        onQueued: () => {
          close();
          queued();
        },
      },
    );
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) close();
      }}
    >
      <DialogContent
        showCloseButton={!pending}
        scrollable={false}
        className="flex max-w-xl flex-col p-0"
      >
        <DialogHeader className="m-0 border-b px-5 py-4 pr-12">
          <DialogTitle className="flex items-center gap-2">
            <Package className="size-5 shrink-0" />
            {t('containers.commit')}
          </DialogTitle>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            {node && <Badge variant="outline">{node.name}</Badge>}
            <span className="truncate font-medium" title={source?.name}>
              {source?.name || target.slice(0, 12)}
            </span>
            {source && <Badge variant="secondary">{dockerState(source.state, t)}</Badge>}
          </div>
        </DialogHeader>
        {loadError ? (
          <div className="grid gap-3 p-5 text-sm">
            <p role="alert" className="break-words text-destructive">
              {loadError}
            </p>
            <Button variant="outline" onClick={refresh}>
              {t('containers.retry')}
            </Button>
          </div>
        ) : !source ? (
          <p role="status" className="p-5 text-sm">
            {t('common.loading')}
          </p>
        ) : (
          <form onSubmit={onSubmit} className="flex min-h-0 flex-col">
            <fieldset
              disabled={pending}
              className="grid min-h-0 min-w-0 gap-4 overflow-y-auto px-5 py-4 text-sm"
            >
              <div className="grid min-w-0 gap-1.5">
                <label htmlFor="commit-tag" className="font-medium">
                  {t('containers.commitTag')}
                </label>
                <Input
                  id="commit-tag"
                  required
                  autoFocus
                  maxLength={384}
                  autoComplete="off"
                  spellCheck={false}
                  className="font-mono"
                  placeholder="my-app:snapshot-01"
                  value={reference}
                  aria-invalid={!!tag && (!candidate || !!tagError || checked?.available === false)}
                  aria-describedby="commit-tag-feedback"
                  onChange={(e) => {
                    setReference(e.target.value);
                    if (e.target.value.trim() !== tag) setVerified(undefined);
                  }}
                />
                <div
                  id="commit-tag-feedback"
                  aria-live="polite"
                  className="text-xs text-muted-foreground"
                >
                  {tagError || checked?.available === false ? (
                    <div className="flex items-center justify-between gap-2">
                      <span className="break-all text-destructive">
                        {tagError || t('containers.commitTaken')}
                      </span>
                      <Button type="button" variant="outline" size="xs" onClick={checkAgain}>
                        {t('common.refresh')}
                      </Button>
                    </div>
                  ) : !candidate ? (
                    t('containers.commitTagHint')
                  ) : !checked ? (
                    t('common.loading')
                  ) : (
                    <div className="flex min-w-0 items-center gap-2 font-mono">
                      <span className="truncate" title={source.image}>
                        {source.image}
                      </span>
                      <ArrowRight aria-hidden className="size-3.5 shrink-0" />
                      <span className="truncate text-foreground" title={tag}>
                        {tag}
                      </span>
                    </div>
                  )}
                </div>
              </div>
              <div className="grid gap-3 sm:grid-cols-[2fr_3fr]">
                <label className="grid gap-1.5">
                  {t('containers.commitAuthor')}
                  <Input name="author" maxLength={128} />
                </label>
                <label className="grid gap-1.5">
                  {t('containers.commitComment')}
                  <Input name="comment" maxLength={512} />
                </label>
              </div>
              {source.state === 'running' && (
                <label className="flex cursor-pointer items-start gap-3">
                  <Switch checked={pause} onCheckedChange={setPause} />
                  <span>
                    {t('containers.commitPause')}
                    <span className="mt-0.5 block text-xs text-muted-foreground">
                      {t(pause ? 'containers.commitPauseHint' : 'containers.commitLiveHint')}
                    </span>
                  </span>
                </label>
              )}
              <label className="flex cursor-pointer items-center gap-3">
                <Switch checked={archive} onCheckedChange={setArchive} />
                {t('containers.commitArchive')}
              </label>
              {archive && (
                <ImageArchiveFields
                  name={tag}
                  node={node}
                  backupDir={backup}
                  path={path}
                  setPath={setPath}
                />
              )}
              <section className="grid min-w-0 gap-2 rounded-md border bg-muted/30 p-3 text-xs leading-relaxed">
                <div className="flex items-start gap-2">
                  <WarningCircle
                    aria-hidden
                    className="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-300"
                  />
                  <span>{t('containers.commitHint', { count: source.variables })}</span>
                </div>
                {source.mounts.length > 0 && (
                  <div className="flex max-h-24 flex-wrap gap-1 overflow-y-auto">
                    {source.mounts.map((mount) => (
                      <code
                        key={mount}
                        className="max-w-full rounded border bg-background px-1.5 py-0.5 break-all"
                      >
                        {mount}
                      </code>
                    ))}
                  </div>
                )}
                <label className="flex cursor-pointer items-start gap-2 font-medium">
                  <NativeInput
                    type="checkbox"
                    className="mt-0.5"
                    checked={acknowledged}
                    required
                    onChange={(e) => setAcknowledged(e.target.checked)}
                  />
                  {t('containers.commitConfirm')}
                </label>
              </section>
            </fieldset>
            <DialogFooter className="m-0 shrink-0 border-t px-5 py-3">
              <Button type="button" variant="outline" disabled={pending} onClick={close}>
                {t('common.cancel')}
              </Button>
              <Button type="submit" disabled={!ready}>
                {t(pending ? 'common.loading' : 'containers.commit')}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
