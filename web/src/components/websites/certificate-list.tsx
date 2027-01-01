import { usePanelCacheState } from '@/hooks/use-panel-cache-state';
import { type ReactNode, useState } from 'react';
import {
  ArrowsClockwise,
  CaretDown,
  CaretUp,
  CaretUpDown,
  DownloadSimple,
  Trash,
} from '@phosphor-icons/react';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/common/async-button';
import { CopyButton } from '@/components/common/copy-button';
import { SearchField } from '@/components/common/search-field';
import { StatusBadge } from '@/components/common/status-badge';
import { TablePagination } from '@/components/common/table-pagination';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DialogPresence, Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useI18n } from '@/hooks/use-i18n';
import { usePageSize } from '@/hooks/use-table-page';
import { api } from '@/lib/api';
import { formatTimestamp } from '@/lib/format';
import type { CertItem } from './types';

import { certificateLabels as statuses, describeCertificate, day, isStaging } from './certificate';

const usageLabels = {
  website: 'cert.sites',
  panel: 'cert.panel',
  acme: 'cert.order',
  unused: 'cert.unused',
} as const;
type Renewal = { id: number; last_task_id: number };
export interface CertificateListProps {
  deletableOrder?: (id: number) => Renewal | undefined;
  orderActions?: (id: number) => ReactNode;
  certs: CertItem[];
  elapsed: number | null;
  isAdmin: boolean;
  reload: () => Promise<void>;
}

export function CertificateList({
  certs,
  elapsed,
  isAdmin,
  reload,
  orderActions,
  deletableOrder,
}: CertificateListProps) {
  const { t } = useI18n();
  const [query, setQuery] = usePanelCacheState('search', 'websites.certs', '');
  const [status, setStatus] = useState('');
  const [usage, setUsage] = useState<keyof typeof usageLabels | ''>('');
  const [sort, setSort] = useState<'none' | 'ascending' | 'descending'>('none');
  const [pageSize, setPageSize] = usePageSize('websites.certificates');
  const [current, setCurrent] = useState(1);
  const [selected, setSelected] = useState<number>();
  const term = query.trim().toLowerCase();
  const rows = certs
    .map((c) => describeCertificate(c, elapsed ?? 0))
    .filter((item) => {
      if (status && status !== item.status) return false;
      if (usage && !item.uses[usage]) return false;
      if (!term) return true;
      const c = item.cert;
      return [
        c.name,
        c.issuer,
        c.source,
        c.fingerprint,
        ...c.domains,
        ...c.sites.flatMap((s) => [s.name, s.domain]),
      ].some((value) => value.toLowerCase().includes(term));
    });
  const detail = certs.find((c) => c.id === selected);
  if (sort !== 'none')
    rows.sort(({ cert: a }, { cert: b }) => {
      if (!a.not_after || !b.not_after) return Number(!a.not_after) - Number(!b.not_after);
      return sort === 'ascending' ? a.not_after - b.not_after : b.not_after - a.not_after;
    });
  const page = Math.min(current, Math.max(1, Math.ceil(rows.length / pageSize)));
  const SortIcon = sort === 'ascending' ? CaretUp : sort === 'descending' ? CaretDown : CaretUpDown;

  function source(c: CertItem) {
    if (c.source === 'manual') return 'PEM';
    if (c.source === 'self_signed') return t('cert.selfSigned');
    return c.source === 'acme' ? 'ACME' : c.source;
  }

  async function download(cert: CertItem) {
    const pem = await api.post<string>('/certificates/' + cert.id + '/download', {});
    const url = URL.createObjectURL(new Blob([pem], { type: 'application/x-pem-file' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'certificate-' + cert.id + '.pem';
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function remove(cert: CertItem, order?: Renewal) {
    const suffix = order ? `?order_id=${order.id}&last_task_id=${order.last_task_id}` : '';
    try {
      await api.delete('/certificates/' + cert.id + suffix);
      toast.success(t('common.selectionDeleted'));
    } finally {
      await reload();
    }
  }

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <SearchField
          label={t('cert.search')}
          className="min-w-0 flex-1 basis-60 sm:w-auto"
          value={query}
          onChange={(value) => {
            setQuery(value);
            setCurrent(1);
          }}
        />
        <NativeSelect
          wrapperClassName="w-fit max-w-full"
          aria-label={t('cert.allStatuses')}
          value={status}
          onChange={(e) => {
            setStatus(e.target.value);
            setCurrent(1);
          }}
        >
          <NativeSelectOption value="">{t('cert.allStatuses')}</NativeSelectOption>
          {Object.entries(statuses).map(([key, label]) => (
            <NativeSelectOption key={key} value={key}>
              {t(label)}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <NativeSelect
          wrapperClassName="w-fit max-w-full"
          aria-label={t('cert.allBindings')}
          value={usage}
          onChange={(e) => {
            setUsage(e.target.value as typeof usage);
            setCurrent(1);
          }}
        >
          <NativeSelectOption value="">{t('cert.allBindings')}</NativeSelectOption>
          {Object.entries(usageLabels).map(([key, label]) => (
            <NativeSelectOption key={key} value={key}>
              {t(label)}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <AsyncButton
          variant="outline"
          size="icon"
          title={t('common.refresh')}
          aria-label={t('common.refresh')}
          onClick={reload}
        >
          <ArrowsClockwise className="size-4" />
        </AsyncButton>
      </div>
      <div className="overflow-hidden rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('common.name')}</TableHead>
              <TableHead>{t('web.certSource')}</TableHead>
              <TableHead>{t('web.certSan')}</TableHead>
              <TableHead>{t('cert.issuer')}</TableHead>
              <TableHead>{t('cert.bindings')}</TableHead>
              <TableHead aria-sort={sort}>
                <button
                  className="inline-flex cursor-pointer items-center gap-1 hover:text-foreground"
                  type="button"
                  onClick={() => {
                    setSort(
                      sort === 'none' ? 'ascending' : sort === 'ascending' ? 'descending' : 'none',
                    );
                    setCurrent(1);
                  }}
                >
                  {t('web.certExpires')}
                  <SortIcon className="size-3.5" />
                </button>
              </TableHead>
              <TableHead className="text-right">{t('common.actions')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {!rows.length && (
              <TableRow>
                <TableCell colSpan={7} className="py-10 text-center text-muted-foreground">
                  {elapsed === null
                    ? t('common.loading')
                    : t(certs.length ? 'cert.noMatch' : 'common.empty')}
                </TableCell>
              </TableRow>
            )}
            {rows
              .slice((page - 1) * pageSize, page * pageSize)
              .map(({ cert: c, status: state, remaining, uses }) => {
                const order = c.bound_acme ? deletableOrder?.(c.id) : undefined;
                const protectedCert = uses.panel || uses.website || (uses.acme && !order);
                const bindings = [
                  c.sites[0]?.domain,
                  c.sites.length > 1 && '+' + (c.sites.length - 1),
                  c.bound_panel && t('cert.panel'),
                  c.bound_acme && t('cert.order'),
                ]
                  .filter(Boolean)
                  .join(' · ');
                return (
                  <TableRow key={c.id}>
                    <TableCell className="max-w-52 break-all font-medium">
                      <button
                        type="button"
                        onClick={() => setSelected(c.id)}
                        className="cursor-pointer text-left hover:underline"
                      >
                        {c.name}
                      </button>
                    </TableCell>
                    <TableCell>
                      <Badge variant="outline">{source(c)}</Badge>
                      {isStaging(c) && (
                        <Badge className="ml-1" variant="secondary">
                          {t('cert.staging')}
                        </Badge>
                      )}
                    </TableCell>
                    <TableCell className="max-w-60 text-xs whitespace-normal break-all">
                      <button
                        className="cursor-pointer text-left hover:underline"
                        onClick={() => setSelected(c.id)}
                      >
                        {c.domains.slice(0, 2).join(', ') || '—'}
                        {c.domains.length > 2 && ' +' + (c.domains.length - 2)}
                      </button>
                    </TableCell>
                    <TableCell className="max-w-44 text-xs">
                      <div className="truncate" title={c.issuer}>
                        {c.issuer || '—'}
                      </div>
                    </TableCell>
                    <TableCell className="max-w-60 text-xs break-all">
                      {!uses.unused ? (
                        <button
                          type="button"
                          className="cursor-pointer text-left hover:underline"
                          onClick={() => setSelected(c.id)}
                        >
                          {bindings}
                        </button>
                      ) : (
                        <span className="text-muted-foreground">{t('cert.unused')}</span>
                      )}
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {state === 'future' || state === 'unknown' ? (
                          <Badge variant="secondary">
                            {t(state === 'future' ? 'cert.future' : 'cert.unknown')}
                          </Badge>
                        ) : (
                          <StatusBadge status={state} />
                        )}
                        {state === 'expiring' && (
                          <span className="text-xs tabular-nums">
                            {remaining < day
                              ? t('cert.lessThanDay')
                              : t('cert.remaining', { days: Math.floor(remaining / day) })}
                          </span>
                        )}
                      </div>
                      <div className="mt-1 text-xs whitespace-nowrap text-muted-foreground tabular-nums">
                        {formatTimestamp(c.not_after)}
                      </div>
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="inline-flex items-center gap-1">
                        {orderActions?.(c.id)}
                        <Button variant="ghost" size="sm" onClick={() => setSelected(c.id)}>
                          {t('cert.details')}
                        </Button>
                        {isAdmin && (
                          <AsyncButton
                            size="icon-sm"
                            variant="ghost"
                            aria-label={t('fs.download') + ' · ' + c.name}
                            title={t('fs.download')}
                            confirm={{
                              title: t('fs.download') + ' · ' + c.name,
                              description: t('cert.exportHint'),
                            }}
                            onClick={() => download(c)}
                          >
                            <DownloadSimple />
                          </AsyncButton>
                        )}
                        {isAdmin && (
                          <span title={protectedCert ? t('cert.inUse') : t('common.delete')}>
                            <AsyncButton
                              variant="ghost"
                              size="icon-sm"
                              disabled={protectedCert}
                              aria-label={protectedCert ? t('cert.inUse') : t('common.delete')}
                              confirm={{
                                title: t('web.certDeleteTitle', { name: c.name }),
                                description: t(order ? 'cert.deleteOrder' : 'web.certDeleteDesc'),
                                confirmText: t('common.delete'),
                                destructive: true,
                              }}
                              onClick={() => remove(c, order)}
                            >
                              <Trash
                                className={
                                  protectedCert ? 'text-muted-foreground' : 'text-destructive'
                                }
                              />
                            </AsyncButton>
                          </span>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
          </TableBody>
        </Table>
        {rows.length > 20 && (
          <TablePagination
            total={rows.length}
            page={page}
            pageSize={pageSize}
            onPageChange={setCurrent}
            onPageSizeChange={setPageSize}
          />
        )}
      </div>
      <DialogPresence>
        {detail && (
          <CertificateDetails
            detail={detail}
            source={source(detail)}
            onClose={() => setSelected(undefined)}
          />
        )}
      </DialogPresence>
    </>
  );
}

function CertificateDetails({
  detail,
  source,
  onClose,
}: {
  detail: CertItem;
  source: string;
  onClose: () => void;
}) {
  const { t } = useI18n();
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle className="break-all">{detail.name}</DialogTitle>
        </DialogHeader>
        <dl className="grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-5 gap-y-3 text-sm [&>dt]:text-muted-foreground">
          <dt>{t('web.certSource')}</dt>
          <dd className="break-words">
            {source} · {detail.issuer}
          </dd>
          <dt>{t('web.certSan')}</dt>
          <dd className="max-h-28 overflow-auto break-all">{detail.domains.join(', ') || '—'}</dd>
          <dt>{t('cert.starts')}</dt>
          <dd className="tabular-nums">{formatTimestamp(detail.not_before)}</dd>
          <dt>{t('web.certExpires')}</dt>
          <dd className="tabular-nums">{formatTimestamp(detail.not_after)}</dd>
          <dt>{t('common.created')}</dt>
          <dd className="tabular-nums">{formatTimestamp(detail.created_at)}</dd>
          <dt>SHA-256</dt>
          <dd className="flex items-center gap-2">
            <code className="min-w-0 text-xs break-all">{detail.fingerprint || '—'}</code>
            {detail.fingerprint && (
              <CopyButton text={detail.fingerprint} size="icon-sm" variant="outline" />
            )}
          </dd>
        </dl>
        <section className="mt-4 space-y-2 border-t pt-4 text-sm">
          <h3 className="font-medium">{t('cert.bindings')}</h3>
          {detail.bound_panel && <Badge variant="outline">{t('cert.panel')}</Badge>}
          {detail.bound_acme && <Badge variant="outline">{t('cert.order')}</Badge>}
          {detail.sites.length > 0 && (
            <ul className="max-h-48 divide-y overflow-y-auto">
              {detail.sites.map((site) => (
                <li key={site.domain} className="flex items-center justify-between gap-2 py-2">
                  <span className="min-w-0 break-all">
                    {site.domain}
                    {site.name && site.name !== site.domain && ' · ' + site.name}
                  </span>
                  <Badge variant="outline">
                    {t(site.enabled ? 'common.enabled' : 'common.disabled')}
                  </Badge>
                </li>
              ))}
            </ul>
          )}
          {(!detail.bound_acme || detail.bound_panel || detail.sites.length > 0) && (
            <p className="text-xs text-muted-foreground">
              {t(detail.bound_panel || detail.sites.length ? 'cert.inUse' : 'cert.unused')}
            </p>
          )}
        </section>
      </DialogContent>
    </Dialog>
  );
}
