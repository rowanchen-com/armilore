import { useCallback, useState } from 'react';
import { NativeInput } from '@/components/ui/native-input';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { CopyButton } from '@/components/common/copy-button';
import { RefreshButton } from '@/components/common/refresh-button';
import { useI18n } from '@/hooks/use-i18n';
import { useConfirm } from '@/hooks/use-confirm';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { formatTimestamp, formatBytes } from '@/lib/format';
import type { DockerRow } from '@/lib/docker/resources';
import { dockerDetail } from '@/lib/docker/api';
import type { VolumeChoice } from './volume-switch';
import type { DockerOperationProps } from './use-docker-task';

type Snapshot = {
  id: string;
  name: string;
  created: number;
  bytes: number;
  volume_bytes: number;
  sha256: string;
  available: boolean;
};
type Inventory = { directory: string; records: Snapshot[]; invalid: number };

export function VolumeSnapshots({
  node,
  pending,
  submit,
  close,
  volumes,
  onRestored,
}: DockerOperationProps & { volumes: DockerRow[]; onRestored?: (choice: VolumeChoice) => void }) {
  const { t } = useI18n();
  const confirm = useConfirm();
  const [data, setData] = useState<Inventory>();
  const [query, setQuery] = useState('');
  const [review, setReview] = useState(false);
  const [selected, setSelected] = useState('');
  const [destination, setDestination] = useState('');
  const read = useCallback(
    async (_get: PollFetcher, signal: AbortSignal) => {
      const info = await dockerDetail<Inventory>('volume_snapshots', 'system', node, signal);
      if (!signal.aborted) setData(info);
    },
    [node],
  );
  const { loading, loadError, refresh } = usePolling(read, { paused: pending, pollMs: 0 });
  const search = query.trim().toLowerCase();
  const rows = data?.records.filter((r) =>
    [r.name, r.id, r.sha256].some((s) => s.toLowerCase().includes(search)),
  );
  const disabled = pending || loading || !!loadError;
  const name = destination.trim();
  const sourceName = data?.records.find((r) => r.id === selected)?.name;
  const source = volumes.find((v) => v.Name === sourceName && v.Archivable && v.Usage);
  async function run(item: Snapshot, restore: boolean) {
    const action = restore ? 'volume.restore' : 'volume.discard';
    const label = t(restore ? 'containers.volumeRestore' : 'containers.discardSnapshot');
    if (
      !(await confirm({
        title: [node?.name, label, item.name].filter(Boolean).join(' · '),
        description: [
          formatTimestamp(item.created),
          item.id,
          restore
            ? t('containers.restoreNew') + ' ' + name + ' · ' + formatBytes(item.volume_bytes)
            : t('containers.discardHint'),
        ].join('\n'),
        typeToConfirm: restore ? name : item.name,
        destructive: !restore,
        confirmText: label,
      }))
    )
      return;
    const target = restore ? name : item.id;
    const ok = await submit(
      { action, target, value: restore ? item.id : '', confirm: target, revision: item.sha256 },
      { onQueued: close },
    );
    if (ok && restore && review && source?.Revision && source.Name === item.name)
      onRestored?.({
        source: item.name,
        revision: source.Revision,
        restored: { name, snapshot: item.id },
      });
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent scrollable={false} className="flex max-h-[90dvh] max-w-3xl flex-col gap-3">
        <DialogHeader className="mb-0 min-w-0 pr-8">
          <DialogTitle className="break-all">
            {[node?.name, t('containers.volumeSnapshots')].filter(Boolean).join(' · ')}
          </DialogTitle>
          {data && (
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <code className="break-all">{data.directory}</code>
              <CopyButton text={data.directory} size="icon-xs" variant="ghost" />
            </div>
          )}
        </DialogHeader>
        <div className="flex items-center gap-2">
          <Input
            value={query}
            type="search"
            placeholder={t('containers.searchSnapshots')}
            aria-label={t('containers.searchSnapshots')}
            onChange={(e) => setQuery(e.target.value)}
          />
          <RefreshButton loading={loading} onClick={refresh} />
        </div>
        {loadError && (
          <p role="alert" className="text-sm text-destructive">
            {loadError}
          </p>
        )}
        {!!data?.invalid && (
          <p role="alert" className="text-sm text-destructive">
            {t('containers.badSnapshot')} · {data.invalid}
          </p>
        )}
        <div className="min-h-0 overflow-y-auto divide-y">
          {!rows?.length && !loadError && (
            <p className="py-12 text-center text-sm text-muted-foreground">
              {t(!data || loading ? 'common.loading' : 'common.empty')}
            </p>
          )}
          {rows?.map((item) => {
            const open = selected === item.id;
            const taken = name === item.name || volumes.some((v) => v.Name === name);
            const valid = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,254}$/.test(name);
            return (
              <section className="space-y-2 py-3 text-sm" key={item.id}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0 flex-1 basis-44">
                    <div className="break-all font-medium">{item.name}</div>
                    <div className="text-xs tabular-nums text-muted-foreground">
                      {formatTimestamp(item.created)} · {formatBytes(item.bytes)}
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={!item.available || disabled}
                      onClick={() =>
                        submit(
                          {
                            action: 'volume.verify',
                            target: item.id,
                            confirm: item.id,
                            revision: item.sha256,
                          },
                          { onQueued: close },
                        )
                      }
                    >
                      {t('containers.verifySnapshot')}
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={!item.available || disabled}
                      aria-expanded={open}
                      onClick={() => {
                        setSelected(open ? '' : item.id);
                        setDestination('');
                        setReview(false);
                      }}
                    >
                      {t('containers.volumeRestore')}
                    </Button>
                    <Button
                      className="text-destructive"
                      variant="ghost"
                      size="sm"
                      disabled={disabled}
                      onClick={() => run(item, false)}
                    >
                      {t('common.delete')}
                    </Button>
                  </div>
                </div>
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  <code className="min-w-0 truncate" title={item.sha256}>
                    SHA-256 · {item.sha256}
                  </code>
                  <CopyButton size="icon-xs" text={item.sha256} variant="ghost" />
                </div>
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  <code className="min-w-0 truncate" title={item.id}>
                    {item.id}/data.tar
                  </code>
                  {data && item.available && (
                    <CopyButton
                      size="icon-xs"
                      text={data.directory + '/' + item.id + '/data.tar'}
                      variant="ghost"
                    />
                  )}
                </div>
                {!item.available && (
                  <div className="text-destructive">{t('containers.badSnapshot')}</div>
                )}
                {open && item.available && (
                  <form
                    className="rounded-lg border bg-muted/30 p-3 space-y-2"
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (valid && !taken && !disabled) void run(item, true);
                    }}
                  >
                    <label className="block space-y-2">
                      {t('containers.restoreNew')}
                      <Input
                        autoFocus
                        value={destination}
                        placeholder={item.name + '-restore'}
                        maxLength={255}
                        onChange={(e) => setDestination(e.target.value)}
                      />
                    </label>
                    {onRestored && source?.Revision && (
                      <label className="flex items-center gap-2">
                        <NativeInput
                          type="checkbox"
                          className="size-4 accent-primary"
                          checked={review}
                          disabled={disabled}
                          onChange={(e) => setReview(e.target.checked)}
                        />
                        {t('containers.reviewAfterRestore')}
                      </label>
                    )}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs text-muted-foreground">
                        {name && (!valid || taken)
                          ? t('containers.invalidVolume')
                          : t('containers.restoreHint')}
                      </span>
                      <Button type="submit" size="sm" disabled={!valid || taken || disabled}>
                        {t('containers.volumeRestore')}
                      </Button>
                    </div>
                  </form>
                )}
              </section>
            );
          })}
        </div>
      </DialogContent>
    </Dialog>
  );
}
