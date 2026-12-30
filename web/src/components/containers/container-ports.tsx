import { useState } from 'react';
import { Link } from 'react-router';
import { ArrowRight, ArrowSquareOut } from '@phosphor-icons/react';
import { CopyButton } from '@/components/common/copy-button';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { useI18n } from '@/hooks/use-i18n';
import { containerPorts, matchesPort, portTarget, portSource, proxyPort } from '@/lib/docker/ports';
import type { DockerRow } from '@/lib/docker/resources';

export function ContainerPortsCell({ raw, open }: { raw: string; open: () => void }) {
  const { t } = useI18n();
  const ports = containerPorts(raw);
  const first = ports.find((port) => port.published) ?? ports[0];
  if (!first) return '—';
  return (
    <button
      type="button"
      onClick={open}
      title={raw}
      className="flex max-w-full cursor-pointer items-center gap-1.5 rounded text-xs hover:text-primary focus-visible:outline-2 focus-visible:outline-ring"
    >
      <span className="grid min-w-0 gap-0.5 text-left">
        <span className="inline-flex min-w-0 flex-wrap items-center gap-1 font-mono break-all">
          {first.published && (
            <>
              {first.published}
              <ArrowRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
            </>
          )}
          {portTarget(first)}
        </span>
        <span className="truncate text-muted-foreground">
          {first.host || (first.protocol && t('containers.notPublished'))}
        </span>
      </span>
      {ports.length > 1 && (
        <span className="rounded bg-muted px-1.5 py-0.5 font-medium tabular-nums">
          +{ports.length - 1}
        </span>
      )}
    </button>
  );
}

export function ContainerPortsDialog({
  row,
  local,
  close,
}: {
  row: DockerRow;
  local: boolean;
  close: () => void;
}) {
  const { t } = useI18n();
  const [query, setQuery] = useState('');
  const [family, setFamily] = useState('');
  const ports = containerPorts(row.Ports || '');
  const search = query.trim().toLowerCase();
  const filtered = ports.filter(
    (port) =>
      matchesPort(port, search) &&
      (!family ||
        (family === 'internal'
          ? !port.published
          : port.published && (family === 'ipv6' ? port.ipv6 : !port.ipv6))),
  );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle className="break-all">
            {t('containers.ports')} · {row.Names}
          </DialogTitle>
        </DialogHeader>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            type="search"
            className="min-w-36 flex-1"
            aria-label={t('containers.portSearch')}
            placeholder={t('containers.portSearch')}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <NativeSelect
            wrapperClassName="w-fit max-w-48"
            value={family}
            onChange={(event) => setFamily(event.target.value)}
            aria-label={t('containers.portType')}
          >
            <NativeSelectOption value="">{t('containers.allPorts')}</NativeSelectOption>
            <NativeSelectOption value="ipv4">IPv4</NativeSelectOption>
            <NativeSelectOption value="ipv6">IPv6</NativeSelectOption>
            <NativeSelectOption value="internal">{t('containers.notPublished')}</NativeSelectOption>
          </NativeSelect>
          <CopyButton
            variant="outline"
            size="sm"
            showLabel
            disabled={!filtered.length}
            text={filtered.map((port) => port.raw).join('\n')}
          />
        </div>
        <div className="mt-3 max-h-[55dvh] overflow-y-auto rounded-md border text-sm">
          <div className="sticky top-0 z-10 grid grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_4rem] gap-2 bg-muted px-3 py-2 text-xs font-medium text-muted-foreground">
            <span>{t('containers.hostPort')}</span>
            <span>{t('containers.port')}</span>
            <span className="text-right tabular-nums">
              {filtered.length}/{ports.length}
            </span>
          </div>
          {!filtered.length && (
            <p className="p-6 text-center text-muted-foreground" role="status">
              {t('containers.noMatches')}
            </p>
          )}
          {filtered.map((port) => {
            const source = portSource(port);
            const proxy = local && row.State === 'running' && proxyPort(port);
            return (
              <div
                key={port.raw}
                className="grid grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_4rem] items-center gap-2 border-t px-3 py-2"
              >
                {source ? (
                  <code className="break-all">{source}</code>
                ) : (
                  <span className="text-muted-foreground">
                    {port.protocol ? t('containers.notPublished') : '—'}
                  </span>
                )}
                <code className="break-all">{portTarget(port)}</code>
                <span className="flex items-center justify-end gap-1">
                  {proxy && (
                    <Button asChild size="icon-xs" variant="ghost">
                      <Link
                        to={'/websites?proxyPort=' + proxy}
                        title={t('containers.proxy')}
                        aria-label={t('containers.proxy') + ' · ' + proxy}
                      >
                        <ArrowSquareOut />
                      </Link>
                    </Button>
                  )}
                  <CopyButton size="icon-xs" variant="ghost" text={source || portTarget(port)} />
                </span>
              </div>
            );
          })}
        </div>
      </DialogContent>
    </Dialog>
  );
}
