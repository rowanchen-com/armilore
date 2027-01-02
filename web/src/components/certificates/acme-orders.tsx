import { usePanelCacheState } from '@/hooks/use-panel-cache-state';
import { type ReactNode, useCallback, useRef, useState } from 'react';
import {
  ArrowsClockwise,
  DotsThree,
  FileText,
  Globe,
  ShieldCheck,
  Trash,
} from '@phosphor-icons/react';
import { toast } from 'sonner';
import { AsyncButton } from '@/components/common/async-button';
import { CopyButton } from '@/components/common/copy-button';
import { SearchField } from '@/components/common/search-field';
import { TablePagination } from '@/components/common/table-pagination';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { StatusBadge } from '@/components/common/status-badge';
import { TaskLogDialog } from '@/components/tasks/task-log-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DialogPresence,
  Dialog,
  DialogContent,
  DialogBody,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useConfirm } from '@/hooks/use-confirm';
import { Spinner } from '@/components/ui/spinner';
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
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { api, errorMessage } from '@/lib/api';
import { formatTimestamp } from '@/lib/format';
import type { Website } from '@/components/websites/types';
import { CertificateList, type CertificateListProps } from './certificate-list';
import { AcmeOrderForm, RenewalFields } from './acme-order-form';
import { DeploymentDialog } from './acme-deployment';
import { siteSelection, validLead, type AcmeAccount, type AcmeDns } from './acme';

export interface AcmeOrder {
  id: number;
  account_id: number;
  dns_provider_id: number;
  account_name: string;
  dns_provider_name: string;
  domains: string[];
  challenge_type: string;
  auto_renew: boolean;
  renew_before_days: number;
  next_renewal: number | null;
  status: string;
  last_error: string;
  not_after: number;
  last_attempt_at: number;
  last_task_id: number;
  task_id: number | null;
  certificate_id: number;
  staging: boolean;
  can_deploy: boolean;
  bound_sites: string[];
  bound_panel: boolean;
  pending_sites: string[];
}

const filters = {
  all: 'cert.allStatuses',
  pending: 'acme.unissued',
  issuing: 'acme.issuing',
  deploying: 'acme.deploying',
  valid: 'status.valid',
  expired: 'status.expired',
  error: 'acme.issueError',
  deploy_error: 'acme.deployError',
} as const;
function statusOf(o: AcmeOrder) {
  return o.status === 'valid' && !o.can_deploy ? 'expired' : o.status;
}

function running(order: AcmeOrder) {
  return order.status === 'issuing' || order.status === 'deploying';
}

export function OrderStatus({ order }: { order: AcmeOrder }) {
  const { t } = useI18n();
  if (running(order))
    return (
      <Badge variant="info">
        <Spinner aria-hidden className="size-3.5" />
        {t(order.status === 'issuing' ? 'acme.issuing' : 'acme.deploying')}
      </Badge>
    );
  if (order.status === 'pending') return <Badge variant="secondary">{t('acme.unissued')}</Badge>;
  if (order.status === 'valid') return <StatusBadge status={statusOf(order)} />;
  if (order.status !== 'error' && order.status !== 'deploy_error')
    return <StatusBadge status={order.status} />;
  const label = t(order.status === 'deploy_error' ? 'acme.deployError' : 'acme.issueError');
  if (!order.last_error) return <Badge variant="destructive">{label}</Badge>;
  return (
    <details className="max-w-72 text-xs">
      <summary className="cursor-pointer text-destructive">{label}</summary>
      <div className="mt-1 flex items-start gap-1 whitespace-pre-wrap wrap-anywhere">
        <span>{errorMessage(order.last_error)}</span>
        <CopyButton text={order.last_error} />
      </div>
    </details>
  );
}

function PolicyDialog({
  order,
  onClose,
  onRefresh,
}: {
  order: AcmeOrder;
  onClose: () => void;
  onRefresh: () => void;
}) {
  const { t } = useI18n();
  const [clearPending, setClearPending] = useState(false);
  const [saving, setSaving] = useState(false);
  const [policy, setPolicy] = useState({
    auto: order.auto_renew,
    days: String(order.renew_before_days),
  });
  async function save() {
    setSaving(true);
    try {
      await api.put(`/acme/orders/${order.id}`, {
        auto_renew: policy.auto,
        renew_before_days: validLead(policy.days) ? +policy.days : order.renew_before_days,
        previous_auto_renew: order.auto_renew,
        previous_days: order.renew_before_days,
        clear_pending: clearPending,
        last_task_id: order.last_task_id,
      });
      toast.success(t('acme.saved'));
      onClose();
    } finally {
      setSaving(false);
      onRefresh();
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogContent showCloseButton={!saving}>
        <DialogHeader>
          <DialogTitle>{t('acme.policy')}</DialogTitle>
        </DialogHeader>
        <p className="text-sm wrap-anywhere">{order.domains.join(', ')}</p>
        <RenewalFields value={policy} onChange={setPolicy} />
        {order.pending_sites.length > 0 && (
          <div className="mt-3 space-y-2 rounded-md border p-3 text-sm">
            <p className="text-xs text-muted-foreground">{t('acme.pendingSites')}</p>
            <p className="wrap-anywhere">{order.pending_sites.join(', ')}</p>
            <label className="flex cursor-pointer items-start gap-2">
              <input
                className="mt-1"
                type="checkbox"
                checked={clearPending}
                onChange={(e) => setClearPending(e.target.checked)}
              />
              {t('acme.clearPending')}
            </label>
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" disabled={saving} onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <AsyncButton disabled={policy.auto && !validLead(policy.days)} onClick={save}>
            {t('common.save')}
          </AsyncButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

interface Props {
  sites: Website[];
  accounts: AcmeAccount[];
  dnsList: AcmeDns[];
  list: CertificateListProps;
  tools: ReactNode;
  onApplyWithoutAccount: () => void;
}

export function AcmeOrders({
  sites,
  accounts,
  dnsList,
  list,
  tools,
  onApplyWithoutAccount,
}: Props) {
  const onCertificatesChanged = list.reload;
  const [managing, setManaging] = useState(false);
  const pendingOrders = useRef(0);
  const { t } = useI18n();
  const confirm = useConfirm();
  const [orders, setOrders] = useState<AcmeOrder[]>();
  const [editing, setEditing] = useState<AcmeOrder>();
  const [binding, setBinding] = useState<AcmeOrder>();
  const [creating, setCreating] = useState(false);
  const [log, setLog] = useState<{ id: number; title: string }>();
  const [search, setSearch] = usePanelCacheState('search', 'websites.acme', '');
  const [filter, setFilter] = useState('all');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = usePageSize('websites.acme');
  const term = search.trim().toLowerCase();
  const filtered = (orders ?? []).filter(
    (o) =>
      (filter === 'all' || statusOf(o) === filter) &&
      (!term ||
        [
          ...o.domains,
          ...o.bound_sites,
          o.bound_panel ? t('cert.panel') : '',
          ...o.pending_sites,
          o.account_name,
          o.dns_provider_name,
          o.task_id ? '#' + o.task_id : '',
        ].some((field) => field.toLowerCase().includes(term))),
  );
  const currentPage = Math.max(1, Math.min(page, Math.ceil(filtered.length / pageSize)));
  const visible = filtered.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  const previous = useRef<string | undefined>(undefined);
  const load = useCallback(
    async (read: PollFetcher) => {
      const data = await read<AcmeOrder[]>('/acme/orders');
      setOrders(data);
      const version = data
        .filter((o) => o.not_after > 0)
        .map((o) =>
          [o.id, o.not_after, o.last_task_id, o.status, o.bound_panel, ...o.bound_sites].join('/'),
        )
        .join(',');
      if (previous.current !== undefined && version !== previous.current)
        void onCertificatesChanged();
      previous.current = version;
    },
    [onCertificatesChanged],
  );
  const { refresh, refreshSilent, loading, loadError } = usePolling(load, {
    trackProgress: false,
    pollMs: orders?.some(running) ? 2500 : 60000,
    delayMs: 0,
  });

  function showTask(id: number | null, title: string) {
    if (id) setLog({ id, title });
    refresh();
  }
  async function start(order: AcmeOrder, action: 'deploy' | 'renew', selected: Website[] = []) {
    pendingOrders.current++;
    try {
      const { task_id } = await api.post<{ task_id: number }>(
        `/acme/orders/${order.id}/${action}`,
        { last_task_id: order.last_task_id, sites: siteSelection(selected) },
      );
      setLog({ id: task_id, title: order.domains.join(', ') });
    } finally {
      pendingOrders.current--;
      refresh();
    }
  }
  async function remove(order: AcmeOrder) {
    pendingOrders.current++;
    try {
      await api.delete(`/acme/orders/${order.id}?last_task_id=${order.last_task_id}`);
    } finally {
      pendingOrders.current--;
      refresh();
    }
  }

  const byCert = new Map(orders?.filter((o) => o.certificate_id).map((o) => [o.certificate_id, o]));
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Button onClick={() => (accounts.length ? setCreating(true) : onApplyWithoutAccount())}>
          <ShieldCheck />
          {t('acme.addOrder')}
        </Button>
        {tools}
        <Button variant="outline" onClick={() => setManaging(true)}>
          {t('acme.orders')}
          {orders?.length ? ' (' + orders.length + ')' : ''}
        </Button>
      </div>
      {loadError && (
        <p role="alert" className="text-sm text-destructive">
          {loadError}
        </p>
      )}
      <CertificateList
        {...list}
        reload={async () => {
          refresh();
          await onCertificatesChanged();
        }}
        deletableOrder={(id) => {
          const order = byCert.get(id);
          return order && !running(order) && !order.pending_sites.length ? order : undefined;
        }}
        orderActions={(id) => {
          const order = byCert.get(id);
          if (!order) return null;
          const retry = order.status === 'deploy_error' && order.can_deploy;
          return (
            <>
              <AsyncButton
                size="sm"
                variant="ghost"
                disabled={running(order)}
                onClick={() => start(order, retry ? 'deploy' : 'renew')}
              >
                {t(retry ? 'acme.deploy' : 'acme.renew')}
              </AsyncButton>
              {order.task_id && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => showTask(order.task_id, order.domains.join(', '))}
                >
                  {t('tasks.log')}
                </Button>
              )}
            </>
          );
        }}
      />
      <Dialog
        open={managing}
        onOpenChange={(open) => {
          if (!pendingOrders.current) setManaging(open);
        }}
      >
        <DialogContent drawer className="sm:max-w-5xl" aria-describedby={undefined}>
          <DialogHeader>
            <DialogTitle>{t('acme.orders')}</DialogTitle>
          </DialogHeader>
          <DialogBody className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              {(!!orders?.length || !!search || filter !== 'all') && (
                <>
                  <SearchField
                    size="sm"
                    label={t('acme.find')}
                    value={search}
                    onChange={(value) => {
                      setPage(1);
                      setSearch(value);
                    }}
                    className="w-full sm:w-72"
                  />
                  <NativeSelect
                    size="sm"
                    aria-label={t('common.status')}
                    value={filter}
                    wrapperClassName="w-fit"
                    onChange={(e) => {
                      setPage(1);
                      setFilter(e.target.value);
                    }}
                  >
                    {Object.entries(filters).map(([value, key]) => (
                      <NativeSelectOption key={value} value={value}>
                        {t(key)}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                </>
              )}
              <Button
                size="sm"
                variant="outline"
                disabled={loading}
                onClick={() => {
                  refresh();
                  void onCertificatesChanged();
                }}
              >
                <ArrowsClockwise />
                {t('common.refresh')}
              </Button>
            </div>
            {loadError && (
              <p role="alert" className="text-sm text-destructive">
                {loadError}
              </p>
            )}
            <div className="overflow-hidden rounded-md border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('web.certSan')}</TableHead>
                    <TableHead>{t('common.status')}</TableHead>
                    <TableHead>{t('web.certExpires')}</TableHead>
                    <TableHead>{t('acme.autoRenew')}</TableHead>
                    <TableHead className="text-right">{t('common.actions')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {!visible.length && !loadError && (
                    <TableRow>
                      <TableCell
                        colSpan={5}
                        className="py-8 text-center text-sm text-muted-foreground"
                      >
                        {t(
                          !orders
                            ? 'common.loading'
                            : orders.length
                              ? 'acme.noMatch'
                              : 'acme.noOrders',
                        )}
                      </TableCell>
                    </TableRow>
                  )}
                  {visible.map((o) => {
                    const busy = running(o);
                    const title = o.domains.join(', ');
                    const retry = o.status === 'deploy_error' && o.can_deploy;
                    return (
                      <TableRow key={o.id}>
                        <TableCell className="max-w-80 whitespace-normal wrap-anywhere">
                          <div className="font-medium">
                            {title}{' '}
                            {o.staging && <Badge variant="secondary">{t('cert.staging')}</Badge>}
                            {o.bound_panel && <Badge variant="outline">{t('cert.panel')}</Badge>}
                          </div>
                          {o.bound_sites.length > 0 && (
                            <div className="mt-1 text-xs text-muted-foreground">
                              {t('cert.sites')} · {o.bound_sites.join(', ')}
                            </div>
                          )}
                          {o.pending_sites.length > 0 && (
                            <div className="mt-1 text-xs text-muted-foreground">
                              {t('acme.pendingSites')} · {o.pending_sites.join(', ')}
                            </div>
                          )}
                          {o.not_after > 0 &&
                            !o.bound_panel &&
                            !o.pending_sites.length &&
                            !o.bound_sites.length && (
                              <div className="mt-1 text-xs text-muted-foreground">
                                {t('acme.noSites')}
                              </div>
                            )}
                          <div className="mt-1 text-xs text-muted-foreground">
                            {o.challenge_type === 'dns01' ? 'DNS-01' : 'HTTP-01'} · {o.account_name}
                            {o.dns_provider_name && ' · ' + o.dns_provider_name}
                          </div>
                        </TableCell>
                        <TableCell>
                          <OrderStatus order={o} />
                          {o.last_attempt_at > 0 && (
                            <div
                              className="mt-1 text-xs text-muted-foreground"
                              title={t('acme.lastAttempt')}
                            >
                              <span className="sr-only">{t('acme.lastAttempt')}</span>
                              {formatTimestamp(o.last_attempt_at)}
                            </div>
                          )}
                        </TableCell>
                        <TableCell className="tabular-nums">
                          {o.not_after > 0 ? formatTimestamp(o.not_after) : '—'}
                        </TableCell>
                        <TableCell>
                          <button
                            type="button"
                            className="text-left text-sm underline decoration-dashed underline-offset-4 hover:text-primary disabled:opacity-60"
                            disabled={busy}
                            title={t('acme.policy')}
                            onClick={() => setEditing(o)}
                          >
                            {t(o.auto_renew ? 'common.enabled' : 'common.disabled')}
                          </button>
                          {o.next_renewal && !busy ? (
                            <div
                              className="mt-1 text-xs text-muted-foreground"
                              title={t('acme.eligible')}
                            >
                              <span className="sr-only">{t('acme.eligible')}</span>
                              {formatTimestamp(o.next_renewal)}
                            </div>
                          ) : null}
                        </TableCell>
                        <TableCell>
                          <div className="flex items-center justify-end gap-1.5">
                            {retry ? (
                              <AsyncButton size="sm" onClick={() => start(o, 'deploy')}>
                                {t('acme.deploy')}
                              </AsyncButton>
                            ) : (
                              <AsyncButton
                                size="sm"
                                variant="outline"
                                disabled={busy}
                                onClick={() => start(o, 'renew')}
                              >
                                {t(o.not_after > 0 ? 'acme.renew' : 'acme.firstIssue')}
                              </AsyncButton>
                            )}
                            {o.can_deploy && !busy && !o.pending_sites.length && (
                              <Button size="sm" variant="outline" onClick={() => setBinding(o)}>
                                <Globe className="size-3.5" />
                                {t('cert.sites')}
                              </Button>
                            )}
                            <DropdownMenu>
                              <DropdownMenuTrigger asChild>
                                <Button
                                  type="button"
                                  size="icon-sm"
                                  variant="ghost"
                                  aria-label={t('common.actions') + ' · ' + title}
                                  title={t('common.actions')}
                                >
                                  <DotsThree weight="bold" className="size-4" />
                                </Button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="end" className="min-w-40">
                                {retry && (
                                  <DropdownMenuItem
                                    disabled={busy}
                                    onSelect={async () => {
                                      const ok = await confirm({
                                        title: t('acme.issue'),
                                        description: t('acme.issueAgain'),
                                      });
                                      if (!ok) return;
                                      await start(o, 'renew');
                                    }}
                                  >
                                    <ArrowsClockwise className="size-4" />
                                    {t(o.not_after > 0 ? 'acme.renew' : 'acme.firstIssue')}
                                  </DropdownMenuItem>
                                )}
                                {o.task_id && (
                                  <DropdownMenuItem onSelect={() => showTask(o.task_id, title)}>
                                    <FileText className="size-4" />
                                    {t('logs.viewDetail')}
                                  </DropdownMenuItem>
                                )}
                                {(retry || o.task_id) && <DropdownMenuSeparator />}
                                <DropdownMenuItem
                                  variant="destructive"
                                  disabled={busy}
                                  onSelect={async () => {
                                    const ok = await confirm({
                                      title: t('common.delete') + ' · ' + title,
                                      description: t('acme.keepCertificate'),
                                      destructive: true,
                                    });
                                    if (!ok) return;
                                    await remove(o);
                                  }}
                                >
                                  <Trash className="size-4" />
                                  {t('common.delete')}
                                </DropdownMenuItem>
                              </DropdownMenuContent>
                            </DropdownMenu>
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
              {filtered.length > 20 && (
                <TablePagination
                  total={filtered.length}
                  page={currentPage}
                  pageSize={pageSize}
                  onPageChange={setPage}
                  onPageSizeChange={setPageSize}
                />
              )}
            </div>
          </DialogBody>
        </DialogContent>
      </Dialog>
      <DialogPresence>
        {binding && (
          <DeploymentDialog
            sites={sites}
            order={binding}
            onClose={() => setBinding(undefined)}
            onDeploy={(selected) => start(binding, 'deploy', selected)}
          />
        )}
      </DialogPresence>
      <DialogPresence>
        {creating && (
          <AcmeOrderForm
            sites={sites}
            accounts={accounts}
            dnsList={dnsList}
            onDnsCreated={onCertificatesChanged}
            onClose={() => setCreating(false)}
            onCreated={(id, title) => {
              setCreating(false);
              setSearch('');
              setFilter('all');
              setPage(1);
              if (!id) setManaging(true);
              showTask(id, title);
            }}
          />
        )}
      </DialogPresence>
      <DialogPresence>
        {editing && (
          <PolicyDialog order={editing} onClose={() => setEditing(undefined)} onRefresh={refresh} />
        )}
      </DialogPresence>
      <TaskLogDialog
        taskId={log?.id ?? null}
        title={log?.title}
        onClose={() => {
          setLog(undefined);
          void refreshSilent();
        }}
        onCompleted={() => {
          void refreshSilent();
          void onCertificatesChanged();
        }}
      />
    </>
  );
}
