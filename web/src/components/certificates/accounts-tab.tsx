import { useCallback, useState } from 'react';
import { ArrowsClockwise, Trash } from '@phosphor-icons/react';
import { toast } from 'sonner';
import { AsyncButton } from '@/components/common/async-button';
import { SearchField } from '@/components/common/search-field';
import { TablePagination } from '@/components/common/table-pagination';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { CardContent } from '@/components/ui/card';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogPresence,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import type { CertItem } from '@/components/websites/types';
import { useI18n } from '@/hooks/use-i18n';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { useTablePage } from '@/hooks/use-table-page';
import { api } from '@/lib/api';
import { formatTimestamp } from '@/lib/format';
import { acmeProviderName, type AcmeAccount, type AcmeDns, type AcmeOrder } from './acme';
import { AddAcmeAccount } from './acme-account-dialog';
import { DnsRecords } from './dns-records';
import { DnsAccountAction } from './acme-dns-dialog';
import { OrderStatus } from './acme-orders';
import { CertificateDetailDrawer } from './certificate-detail-drawer';
import { primaryDomain } from './certificate';

type Account = AcmeAccount | AcmeDns;

export function AccountsTab({ tab }: { tab: 'dns' | 'acme' }) {
  const { t } = useI18n();
  const dns = tab === 'dns';
  const endpoint = dns ? '/acme/dns-providers' : '/acme/accounts';
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [orders, setOrders] = useState<AcmeOrder[]>([]);
  const [certs, setCerts] = useState<CertItem[]>([]);
  const [selected, setSelected] = useState<number>();
  const [search, setSearch] = useState('');
  const load = useCallback(
    async (read: PollFetcher) => {
      const [accounts, orders, certs] = await Promise.all([
        read<Account[]>(endpoint),
        read<AcmeOrder[]>('/acme/orders'),
        read<CertItem[]>('/certificates'),
      ]);
      setAccounts(accounts);
      setOrders(orders);
      setCerts(certs);
    },
    [endpoint],
  );
  const { refresh, refreshSilent, loading, loadError } = usePolling(load, {
    pollMs: orders.some((order) => order.status === 'issuing' || order.status === 'deploying')
      ? 5000
      : 60000,
    trackProgress: true,
  });
  const related = new Map<number, AcmeOrder[]>();
  for (const order of orders) {
    const id = dns ? order.dns_provider_id : order.account_id;
    if (!id) continue;
    const items = related.get(id) ?? [];
    items.push(order);
    related.set(id, items);
  }
  const term = search.trim().toLowerCase();
  const rows = accounts.filter(
    (a) =>
      !term ||
      [
        a.name,
        acmeProviderName(a.provider, t),
        'email' in a ? a.email : '',
        ...(related.get(a.id) ?? []).flatMap((o) => o.domains),
      ].some((v) => v.toLowerCase().includes(term)),
  );
  const page = useTablePage(rows, term, 'certificates.' + tab);
  const account = accounts.find((a) => a.id === selected);

  return (
    <CardContent className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        {dns ? <DnsAccountAction onSaved={refresh} /> : <AddAcmeAccount refresh={refresh} />}
        <SearchField
          className="min-w-0 sm:ml-auto sm:w-80"
          label={t('acme.searchAccounts')}
          value={search}
          onChange={setSearch}
        />
        <AsyncButton
          variant="outline"
          size="icon"
          title={t('common.refresh')}
          aria-label={t('common.refresh')}
          disabled={loading}
          onClick={refreshSilent}
        >
          <ArrowsClockwise />
        </AsyncButton>
      </div>
      {loadError && (
        <p role="alert" className="text-sm break-words text-destructive">
          {loadError}
        </p>
      )}
      <div className="overflow-hidden rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('common.name')}</TableHead>
              <TableHead>{t('acme.provider')}</TableHead>
              {!dns && <TableHead>{t('acme.email')}</TableHead>}
              <TableHead>{t('acme.linked')}</TableHead>
              <TableHead>{t('common.created')}</TableHead>
              <TableHead className="text-right">{t('common.actions')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {!page.rows.length && !loadError && (
              <TableRow>
                <TableCell
                  colSpan={dns ? 5 : 6}
                  className="py-10 text-center text-muted-foreground"
                >
                  {t(
                    loading
                      ? 'common.loading'
                      : term
                        ? 'common.noResults'
                        : dns
                          ? 'acme.noDns'
                          : 'acme.noAccounts',
                  )}
                </TableCell>
              </TableRow>
            )}
            {page.rows.map((a) => {
              const linked = related.get(a.id) ?? [];
              const busy = linked.some((o) => o.status === 'issuing');
              return (
                <TableRow key={a.id}>
                  <TableCell className="max-w-60 font-medium whitespace-normal wrap-anywhere">
                    {a.name}
                  </TableCell>
                  <TableCell>
                    <Badge variant="secondary">{acmeProviderName(a.provider, t)}</Badge>
                  </TableCell>
                  {'email' in a && (
                    <TableCell className="max-w-60 wrap-anywhere whitespace-normal">
                      {a.email}
                    </TableCell>
                  )}
                  <TableCell>
                    {linked.length ? (
                      <Button
                        size="sm"
                        variant="link"
                        className="px-0"
                        onClick={() => setSelected(a.id)}
                      >
                        {t('acme.linkedCount', {
                          count: linked.filter((o) => o.certificate_id > 0).length,
                          orders: linked.length,
                        })}
                      </Button>
                    ) : (
                      <span className="text-xs text-muted-foreground">{t('cert.unused')}</span>
                    )}
                  </TableCell>
                  <TableCell className="text-xs tabular-nums text-muted-foreground">
                    {formatTimestamp(a.created_at)}
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="inline-flex items-center gap-1">
                      {!('email' in a) && (
                        <>
                          <DnsRecords account={a} />
                          <DnsAccountAction account={a} onSaved={refresh} disabled={busy} />
                        </>
                      )}
                      <span title={linked.length ? t('acme.inUse') : t('common.delete')}>
                        <AsyncButton
                          size="icon-sm"
                          variant="ghost"
                          disabled={!!linked.length}
                          aria-label={t('common.delete') + ' · ' + a.name}
                          confirm={{
                            title: t('common.delete') + ' · ' + a.name,
                            destructive: true,
                            confirmText: t('common.delete'),
                          }}
                          onClick={async () => {
                            try {
                              await api.delete(endpoint + '/' + a.id);
                              toast.success(t('common.selectionDeleted'));
                            } finally {
                              refresh();
                            }
                          }}
                        >
                          <Trash
                            className={linked.length ? 'text-muted-foreground' : 'text-destructive'}
                          />
                        </AsyncButton>
                      </span>
                    </div>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
        {page.pagination && <TablePagination {...page.pagination} />}
      </div>
      <DialogPresence>
        {account && (
          <LinkedCertificates
            account={account}
            orders={related.get(account.id) ?? []}
            certs={certs}
            reload={refreshSilent}
            close={() => setSelected(undefined)}
          />
        )}
      </DialogPresence>
    </CardContent>
  );
}

function LinkedCertificates({
  account,
  orders,
  certs,
  reload,
  close,
}: {
  account: Account;
  orders: AcmeOrder[];
  certs: CertItem[];
  reload: () => Promise<void>;
  close: () => void;
}) {
  const { t } = useI18n();
  const [selected, setSelected] = useState<number>();
  const byId = new Map(certs.map((c) => [c.id, c]));
  const detail = selected ? byId.get(selected) : undefined;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent drawer className="sm:max-w-3xl" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle className="wrap-anywhere">
            {t('acme.linked')} · {account.name}
          </DialogTitle>
        </DialogHeader>
        <DialogBody>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('cert.ssl')}</TableHead>
                <TableHead>{t('cert.order')}</TableHead>
                <TableHead>{t('web.certExpires')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {orders.map((order) => {
                const cert = byId.get(order.certificate_id);
                return (
                  <TableRow key={order.id}>
                    <TableCell className="max-w-64 whitespace-normal wrap-anywhere">
                      {cert && (
                        <button
                          className="cursor-pointer text-left text-primary hover:underline"
                          onClick={() => setSelected(cert.id)}
                        >
                          {primaryDomain(cert)}
                        </button>
                      )}
                      <div className="text-xs text-muted-foreground">
                        {order.domains.join(', ')}
                      </div>
                    </TableCell>
                    <TableCell>
                      <OrderStatus order={order} />
                    </TableCell>
                    <TableCell className="text-xs tabular-nums">
                      {cert ? formatTimestamp(cert.not_after) : '—'}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
          <DialogPresence>
            {detail && (
              <CertificateDetailDrawer
                key={detail.id + ':' + detail.fingerprint}
                cert={detail}
                isAdmin
                reload={reload}
                onClose={() => setSelected(undefined)}
              />
            )}
          </DialogPresence>
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
