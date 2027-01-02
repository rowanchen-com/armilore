import { useState } from 'react';
import { useSearchParams } from 'react-router';
import {
  ArrowsClockwise,
  CaretDown,
  CaretUp,
  CaretUpDown,
  PencilSimple,
  ShieldCheck,
} from '@phosphor-icons/react';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/common/async-button';
import { SearchField } from '@/components/common/search-field';
import { StatusBadge } from '@/components/common/status-badge';
import { TablePagination } from '@/components/common/table-pagination';
import { NativeInput } from '@/components/ui/native-input';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DialogPresence } from '@/components/ui/dialog';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Spinner } from '@/components/ui/spinner';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { CertItem } from '@/components/websites/types';
import { useI18n } from '@/hooks/use-i18n';
import { usePanelCacheState } from '@/hooks/use-panel-cache-state';
import { useTablePage } from '@/hooks/use-table-page';
import { api, errorMessage } from '@/lib/api';
import { formatTimestamp } from '@/lib/format';
import { certificateMethod, daysLeft, day } from './certificate';
import { CertificateActions, RenewalSwitch } from './certificate-actions';
import { CertificateDetailDrawer } from './certificate-detail-drawer';
import { CertificateEditor } from './certificate-editor';
import {
  certificateRows,
  matches,
  statuses,
  usageLabels,
  type CertificateRow,
  type Editor,
  type Management,
} from './certificate-rows';

export interface CertificateListProps {
  admin?: Management;
  certs: CertItem[];
  elapsed: number | null;
  reload: () => Promise<void>;
}

interface BatchResult {
  deleted: number[];
  skipped: {
    id: number;
    reason: 'bound' | 'order' | 'missing';
    bound_panel: boolean;
    bound_sites: CertItem['bound_sites'];
  }[];
}

function CertificateStatus({ item }: { item: CertificateRow }) {
  const { t } = useI18n();
  const { status, error, busy } = item;
  if (status === 'valid' || status === 'expiring' || status === 'expired')
    return <StatusBadge status={status} />;
  const failed = status === 'deploy_error' || status === 'error';
  return (
    <Badge
      variant={busy ? 'info' : failed ? 'destructive' : 'secondary'}
      title={error ? errorMessage(error) : undefined}
    >
      {busy && <Spinner aria-hidden />}
      {t(statuses[status])}
    </Badge>
  );
}

function SelectCertificate({
  item,
  checked,
  onChange,
}: {
  item: CertificateRow;
  checked: boolean;
  onChange: () => void;
}) {
  const { t } = useI18n();
  const { cert, order } = item;
  if (!cert) return null;
  const checkbox = (
    <NativeInput
      type="checkbox"
      className="block size-4 disabled:pointer-events-none"
      aria-label={item.primary}
      checked={checked}
      disabled={item.inUse}
      onChange={onChange}
    />
  );
  if (!item.inUse) return checkbox;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="block w-fit cursor-not-allowed" tabIndex={0}>
          {checkbox}
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-h-60 max-w-72 space-y-1 overflow-auto wrap-anywhere">
        <p>{t('cert.inUse')}</p>
        {cert.bound_panel && <p>{t('cert.panel')}</p>}
        {!!cert.bound_sites.length && (
          <p>
            {t('cert.sites')} · {cert.bound_sites.map((site) => site.domain).join(', ')}
          </p>
        )}
        {order && !!order.pending_sites.length && (
          <p>
            {t('acme.pendingSites')} · {order.pending_sites.join(', ')}
          </p>
        )}
        {item.busy && <p>{t(statuses[item.status])}</p>}
      </TooltipContent>
    </Tooltip>
  );
}

function OtherDomains({ item, onOpen }: { item: CertificateRow; onOpen: () => void }) {
  if (!item.others.length) return '—';
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          className="inline-flex max-w-full cursor-pointer items-center gap-1.5 hover:underline"
          onClick={onOpen}
        >
          <span className="truncate">{item.others[0]}</span>
          {item.others.length > 1 && <Badge variant="secondary">+{item.others.length - 1}</Badge>}
        </button>
      </TooltipTrigger>
      <TooltipContent className="max-h-60 max-w-xs overflow-auto wrap-anywhere">
        {[item.primary, ...item.others].map((name) => (
          <div key={name}>{name}</div>
        ))}
      </TooltipContent>
    </Tooltip>
  );
}

export function CertificateList({ certs, elapsed, admin, reload }: CertificateListProps) {
  const { t } = useI18n();
  const [query, setQuery] = usePanelCacheState('search', 'websites.certs', '');
  const [status, setStatus] = useState('');
  const [source, setSource] = useState('');
  const [usage, setUsage] = useState<keyof typeof usageLabels | ''>('');
  const [sort, setSort] = useState<'none' | 'ascending' | 'descending'>('none');
  const [params] = useSearchParams();
  const [detailId, setDetailId] = useState<number | undefined>(
    () => Number(params.get('detail')) || undefined,
  );
  const [editing, setEditing] = useState<Editor>();
  const [picked, setPicked] = useState(new Set<string>());
  const [skipped, setSkipped] = useState<string[]>([]);
  const term = query.trim().toLowerCase();
  const inventory = certificateRows(certs, admin?.orders ?? [], elapsed ?? 0);
  const rows = inventory.filter(
    (item) =>
      (!status || item.status === status) &&
      (!source || item.source === source) &&
      (!usage || item.uses[usage]) &&
      matches(item, term),
  );
  if (sort !== 'none')
    rows.sort(({ cert: a }, { cert: b }) => {
      if (!a?.not_after || !b?.not_after) return Number(!a?.not_after) - Number(!b?.not_after);
      return sort === 'ascending' ? a.not_after - b.not_after : b.not_after - a.not_after;
    });
  const page = useTablePage(
    rows,
    JSON.stringify([term, status, source, usage, sort]),
    'websites.certificates',
  );
  const SortIcon = sort === 'ascending' ? CaretUp : sort === 'descending' ? CaretDown : CaretUpDown;
  const eligible = page.rows.filter((row) => row.cert && !row.inUse);
  // Selection is confined to the current page. Never delete a filtered-out or newly bound item.
  const selected = eligible.filter(({ key }) => picked.has(key));
  const detail = certs.find((cert) => cert.id === detailId);

  // Use the same transaction checks and binding report for individual and bulk removals.
  async function remove(candidates: CertificateRow[]) {
    const items = candidates.flatMap(({ cert, order }) =>
      cert ? [{ id: cert.id, order_id: order?.id, last_task_id: order?.last_task_id }] : [],
    );
    if (!items.length) return;
    try {
      const result = await api.post<BatchResult>('/certificates/batch-delete', { items });
      setPicked((current) => {
        const next = new Set(current);
        for (const { key } of candidates) next.delete(key);
        return next;
      });
      setSkipped(
        result.skipped.map(({ id, reason, bound_panel, bound_sites }) =>
          [
            candidates.find(({ cert }) => cert?.id === id)?.primary ?? '#' + id,
            t(
              reason === 'bound'
                ? 'cert.inUse'
                : reason === 'order'
                  ? 'cert.orderBusy'
                  : 'cert.notFound',
            ),
            bound_panel && t('cert.panel'),
            ...bound_sites.map((site) => site.domain),
          ]
            .filter(Boolean)
            .join(' · '),
        ),
      );
      const summary = t('cert.batchResult', {
        deleted: result.deleted.length,
        skipped: result.skipped.length,
      });
      if (result.skipped.length) toast.warning(summary);
      else toast.success(summary);
    } finally {
      await reload();
    }
  }

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        {admin && (
          <div className="flex flex-wrap items-center gap-2">
            <Button onClick={() => admin.create()}>
              <ShieldCheck />
              {t('acme.addOrder')}
            </Button>
            <Button variant="outline" onClick={() => setEditing({ mode: 'upload' })}>
              {t('web.addCert')}
            </Button>
            <Button variant="outline" onClick={() => setEditing({ mode: 'self_signed' })}>
              {t('cert.createSelf')}
            </Button>
            <AsyncButton
              variant="outline"
              disabled={!selected.length}
              className="enabled:text-destructive"
              confirm={{
                title: t('web.certDeleteTitle', {
                  name: selected.map((row) => row.primary).join(', '),
                }),
                description: t(
                  selected.some((item) => item.order) ? 'cert.deleteOrder' : 'web.certDeleteDesc',
                ),
                confirmText: t('common.delete'),
                destructive: true,
              }}
              onClick={() => remove(selected)}
            >
              {t('cert.batchDelete')}
              {selected.length ? ' (' + selected.length + ')' : ''}
            </AsyncButton>
            <Button variant="ghost" onClick={() => admin.manage()}>
              {t('acme.orders')}
              {admin.orders.length ? ' (' + admin.orders.length + ')' : ''}
            </Button>
          </div>
        )}
        <div className="ml-auto flex min-w-0 flex-1 basis-[36rem] flex-wrap items-center justify-end gap-2">
          <SearchField
            label={t('cert.search')}
            className="flex-1 basis-56 sm:max-w-96"
            value={query}
            onChange={setQuery}
          />
          <NativeSelect
            wrapperClassName="w-fit max-w-full"
            aria-label={t('cert.allSources')}
            value={source}
            onChange={(e) => setSource(e.target.value)}
          >
            <NativeSelectOption value="">{t('cert.allSources')}</NativeSelectOption>
            {(['manual', 'self_signed', 'acme'] as const).map((value) => (
              <NativeSelectOption key={value} value={value}>
                {certificateMethod(t, value)}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <NativeSelect
            wrapperClassName="w-fit max-w-full"
            aria-label={t('cert.allStatuses')}
            value={status}
            onChange={(e) => setStatus(e.target.value)}
          >
            <NativeSelectOption value="">{t('cert.allStatuses')}</NativeSelectOption>
            {Object.entries(statuses).map(([key, label]) => (
              <NativeSelectOption value={key} key={key}>
                {t(label)}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <NativeSelect
            wrapperClassName="w-fit max-w-full"
            aria-label={t('cert.allBindings')}
            value={usage}
            onChange={(e) => setUsage(e.target.value as typeof usage)}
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
      </div>
      {skipped.length > 0 && (
        <div
          role="alert"
          className="flex items-start justify-between gap-3 rounded-md border p-3 text-sm"
        >
          <ul className="max-h-48 space-y-2 overflow-auto wrap-anywhere">
            {skipped.map((reason, index) => (
              <li key={index}>{reason}</li>
            ))}
          </ul>
          <Button size="sm" variant="ghost" onClick={() => setSkipped([])}>
            {t('common.close')}
          </Button>
        </div>
      )}
      <div className="overflow-hidden rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              {admin && (
                <TableHead className="w-10">
                  <NativeInput
                    type="checkbox"
                    className="block size-4"
                    aria-label={t('common.selectPage')}
                    disabled={!eligible.length}
                    checked={!!eligible.length && selected.length === eligible.length}
                    ref={(element) => {
                      if (element)
                        element.indeterminate =
                          !!selected.length && selected.length < eligible.length;
                    }}
                    onChange={(e) =>
                      setPicked(new Set(e.target.checked ? eligible.map(({ key }) => key) : []))
                    }
                  />
                </TableHead>
              )}
              <TableHead>{t('cert.primary')}</TableHead>
              <TableHead>{t('cert.others')}</TableHead>
              <TableHead>{t('cert.method')}</TableHead>
              <TableHead>{t('acme.accounts')}</TableHead>
              <TableHead>{t('common.status')}</TableHead>
              <TableHead>{t('tasks.log')}</TableHead>
              <TableHead>{t('cert.issuer')}</TableHead>
              <TableHead>{t('web.remark')}</TableHead>
              <TableHead>{t('acme.autoRenew')}</TableHead>
              <TableHead aria-sort={sort}>
                <button
                  type="button"
                  className="inline-flex cursor-pointer items-center gap-1 hover:text-foreground"
                  onClick={() =>
                    setSort(
                      sort === 'none' ? 'ascending' : sort === 'ascending' ? 'descending' : 'none',
                    )
                  }
                >
                  {t('common.expiresAt')}
                  <SortIcon className="size-3.5" />
                </button>
              </TableHead>
              <TableHead className="right-0 bg-muted text-right md:sticky">
                {t('common.actions')}
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {!rows.length && (
              <TableRow>
                <TableCell
                  colSpan={admin ? 12 : 11}
                  className="py-10 text-center text-muted-foreground"
                >
                  {elapsed === null
                    ? t('common.loading')
                    : t(inventory.length ? 'cert.noMatch' : 'common.empty')}
                </TableCell>
              </TableRow>
            )}
            {page.rows.map((item) => {
              const { cert, order, primary, remaining, task, key } = item;
              const checked = !item.inUse && picked.has(key);
              const open = () => (cert ? setDetailId(cert.id) : admin?.manage(order));
              return (
                <TableRow key={key} data-state={checked ? 'selected' : undefined}>
                  {admin && (
                    <TableCell>
                      <SelectCertificate
                        item={item}
                        checked={checked}
                        onChange={() => {
                          const next = new Set(selected.map((row) => row.key));
                          if (checked) next.delete(key);
                          else next.add(key);
                          setPicked(next);
                        }}
                      />
                    </TableCell>
                  )}
                  <TableCell className="min-w-36 max-w-60">
                    <button
                      className="cursor-pointer text-left font-medium wrap-anywhere text-(--link) hover:underline"
                      onClick={open}
                    >
                      {primary}
                    </button>
                    <div className="flex flex-wrap gap-1 not-empty:mt-1">
                      {cert?.bound_panel && <Badge variant="info">{t('cert.panel')}</Badge>}
                      {item.staging && <Badge variant="warning">{t('cert.staging')}</Badge>}
                      {!!cert?.bound_sites.length && (
                        <Badge
                          variant="outline"
                          title={cert.bound_sites.map((site) => site.domain).join(', ')}
                        >
                          {t('cert.sites')} · {cert.bound_sites.length}
                        </Badge>
                      )}
                    </div>
                  </TableCell>
                  <TableCell className="max-w-44 text-xs">
                    <OtherDomains item={item} onOpen={open} />
                  </TableCell>
                  <TableCell className="text-xs whitespace-nowrap">
                    {certificateMethod(
                      t,
                      item.source,
                      order?.challenge_type ?? cert?.challenge_type,
                    )}
                  </TableCell>
                  <TableCell className="max-w-36 text-xs">
                    <div className="truncate" title={item.account ?? undefined}>
                      {item.account || '—'}
                    </div>
                    {item.dns && (
                      <div title={item.dns} className="mt-1 truncate text-muted-foreground">
                        {item.dns}
                      </div>
                    )}
                  </TableCell>
                  <TableCell>
                    <CertificateStatus item={item} />
                  </TableCell>
                  <TableCell>
                    {admin && task ? (
                      <Button
                        variant="link"
                        size="sm"
                        className="px-0"
                        onClick={() => admin.showTask(task, primary)}
                      >
                        {t('cert.view')}
                      </Button>
                    ) : (
                      '—'
                    )}
                  </TableCell>
                  <TableCell className="max-w-40 text-xs">
                    <div className="truncate" title={cert?.issuer_dn}>
                      {cert?.issuer_org || '—'}
                    </div>
                  </TableCell>
                  <TableCell className="max-w-36">
                    <div className="flex items-center gap-1 text-xs">
                      <span className="truncate" title={cert?.description}>
                        {cert?.description || '—'}
                      </span>
                      {cert && admin && (
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          aria-label={t('cert.editNote') + ' · ' + primary}
                          title={t('cert.editNote')}
                          onClick={() => setEditing({ mode: 'note', cert })}
                        >
                          <PencilSimple />
                        </Button>
                      )}
                    </div>
                  </TableCell>
                  <TableCell>
                    <RenewalSwitch item={item} admin={admin} reload={reload} />
                  </TableCell>
                  <TableCell className="text-xs whitespace-nowrap tabular-nums">
                    <div title={formatTimestamp(cert?.not_after)}>
                      {formatTimestamp(cert?.not_after).slice(0, 10)}
                    </div>
                    {!!cert?.not_after && (
                      <Badge
                        variant={
                          remaining <= 0
                            ? 'destructive'
                            : remaining <= 30 * day
                              ? 'warning'
                              : 'secondary'
                        }
                        className="mt-1"
                      >
                        {daysLeft(t, remaining)}
                      </Badge>
                    )}
                  </TableCell>
                  <TableCell className="right-0 bg-card text-right md:sticky md:shadow-[-1px_0_0_var(--border)]">
                    <CertificateActions
                      item={item}
                      admin={admin}
                      elapsed={elapsed ?? 0}
                      reload={reload}
                      onDetail={open}
                      onEdit={setEditing}
                      onDelete={() => remove([item])}
                    />
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
        {page.pagination && <TablePagination {...page.pagination} />}
      </div>
      <DialogPresence>
        {detail && (
          <CertificateDetailDrawer
            key={detail.id + ':' + detail.fingerprint}
            cert={detail}
            isAdmin={!!admin}
            listElapsed={elapsed ?? 0}
            reload={reload}
            onClose={() => setDetailId(undefined)}
            onUpdate={(cert) => {
              setDetailId(undefined);
              setEditing({ mode: 'upload', cert });
            }}
          />
        )}
      </DialogPresence>
      <DialogPresence>
        {admin && editing && (
          <CertificateEditor {...editing} onClose={() => setEditing(undefined)} reload={reload} />
        )}
      </DialogPresence>
    </>
  );
}
