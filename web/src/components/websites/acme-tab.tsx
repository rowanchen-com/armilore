import { useCallback, useEffect, useState } from 'react';
import { ArrowsClockwise, Plus, ShieldCheck, Trash } from '@phosphor-icons/react';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/async-button';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { CardContent } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Switch } from '@/components/ui/switch';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import { formatTimestamp } from '@/lib/format';

interface AcmeAccount {
  id: number;
  name: string;
  email: string;
  provider: string;
  registered: boolean;
  created_at: number;
}

interface AcmeDns {
  id: number;
  name: string;
  provider: string;
  created_at: number;
}

interface AcmeOrder {
  id: number;
  account_name: string;
  dns_provider_name: string;
  domains: string[];
  challenge_type: string;
  auto_renew: boolean;
  status: string;
  last_error: string;
  not_after: number;
}

interface Props {
  isAdmin: boolean;
  onCertificatesChanged: () => Promise<void>;
}

export function AcmeTab({ isAdmin, onCertificatesChanged }: Props) {
  const { t } = useI18n();
  const [accounts, setAccounts] = useState<AcmeAccount[]>([]);
  const [dnsList, setDnsList] = useState<AcmeDns[]>([]);
  const [orders, setOrders] = useState<AcmeOrder[]>([]);

  const [acctOpen, setAcctOpen] = useState(false);
  const [acctName, setAcctName] = useState('');
  const [acctEmail, setAcctEmail] = useState('');
  const [acctProvider, setAcctProvider] = useState('letsencrypt');
  const [eabKid, setEabKid] = useState('');
  const [eabHmac, setEabHmac] = useState('');

  const [dnsOpen, setDnsOpen] = useState(false);
  const [dnsName, setDnsName] = useState('');
  const [dnsProvider, setDnsProvider] = useState<'cloudflare' | 'aliyun' | 'dnspod'>('cloudflare');
  const [cfToken, setCfToken] = useState('');
  const [keyId, setKeyId] = useState('');
  const [keySecret, setKeySecret] = useState('');

  const [orderOpen, setOrderOpen] = useState(false);
  const [orderAcct, setOrderAcct] = useState('');
  const [orderDns, setOrderDns] = useState('0');
  const [orderDomains, setOrderDomains] = useState('');
  const [orderChallenge, setOrderChallenge] = useState<'http01' | 'dns01'>('http01');
  const [orderAutoRenew, setOrderAutoRenew] = useState(true);

  const load = useCallback(async () => {
    if (!isAdmin) return;
    try {
      const [a, d, o] = await Promise.all([
        api.get<AcmeAccount[]>('/acme/accounts'),
        api.get<AcmeDns[]>('/acme/dns-providers'),
        api.get<AcmeOrder[]>('/acme/orders'),
      ]);
      setAccounts(a || []);
      setDnsList(d || []);
      setOrders(o || []);
      if (a?.length) setOrderAcct((prev) => prev || String(a[0].id));
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }, [isAdmin]);

  useEffect(() => {
    queueMicrotask(() => {
      void load();
    });
  }, [load]);

  async function createAccount() {
    try {
      await api.post('/acme/accounts', {
        name: acctName.trim(),
        email: acctEmail.trim(),
        provider: acctProvider,
        eab_kid: eabKid.trim(),
        eab_hmac: eabHmac.trim(),
      });
      toast.success(t('common.create'));
      setAcctOpen(false);
      setAcctName('');
      setAcctEmail('');
      setEabKid('');
      setEabHmac('');
      await load();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  async function createDns() {
    try {
      const credentials =
        dnsProvider === 'cloudflare'
          ? { api_token: cfToken.trim() }
          : dnsProvider === 'aliyun'
            ? { access_key_id: keyId.trim(), access_key_secret: keySecret.trim() }
            : { secret_id: keyId.trim(), secret_key: keySecret.trim() };
      await api.post('/acme/dns-providers', {
        name: dnsName.trim(),
        provider: dnsProvider,
        credentials,
      });
      toast.success(t('common.create'));
      setDnsOpen(false);
      setDnsName('');
      setCfToken('');
      setKeyId('');
      setKeySecret('');
      await load();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  async function createOrder() {
    const domains = orderDomains
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    try {
      await api.post('/acme/orders', {
        account_id: Number(orderAcct),
        dns_provider_id: orderChallenge === 'dns01' ? Number(orderDns) : 0,
        domains,
        challenge_type: orderChallenge,
        auto_renew: orderAutoRenew,
        issue_now: false,
      });
      toast.success(t('common.create'));
      setOrderOpen(false);
      setOrderDomains('');
      await load();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  async function renewOrder(id: number) {
    try {
      await api.post(`/acme/orders/${id}/renew`, {});
      toast.success(t('acme.issued'));
      await Promise.all([load(), onCertificatesChanged()]);
    } catch (e) {
      toast.error(errorMessage(e));
      await load();
    }
  }

  return (
    <CardContent className="space-y-6 p-4">
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">{t('acme.orders')}</h3>
          {isAdmin && (
            <Button size="sm" disabled={accounts.length === 0} onClick={() => setOrderOpen(true)}>
              <ShieldCheck className="size-3.5" />
              {t('acme.addOrder')}
            </Button>
          )}
        </div>
        <div className="overflow-hidden rounded-md border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('web.certSan')}</TableHead>
                <TableHead>{t('acme.challenge')}</TableHead>
                <TableHead>{t('common.status')}</TableHead>
                <TableHead>{t('web.certExpires')}</TableHead>
                <TableHead className="text-right">{t('common.actions')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {orders.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={5} className="py-8 text-center text-xs text-muted-foreground">
                    {t('acme.noOrders')}
                  </TableCell>
                </TableRow>
              ) : (
                orders.map((o) => (
                  <TableRow key={o.id}>
                    <TableCell className="font-mono text-xs">
                      <div>{o.domains.join(', ')}</div>
                      <div className="text-2xs text-muted-foreground">
                        {o.account_name}
                        {o.dns_provider_name ? ` · ${o.dns_provider_name}` : ''}
                      </div>
                    </TableCell>
                    <TableCell>
                      <Badge variant="outline" className="font-mono uppercase">
                        {o.challenge_type}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      <Badge
                        variant={
                          o.status === 'valid'
                            ? 'success'
                            : o.status === 'error'
                              ? 'destructive'
                              : 'secondary'
                        }
                      >
                        {o.status}
                      </Badge>
                      {o.last_error && (
                        <div
                          className="mt-1 max-w-64 truncate text-2xs text-destructive"
                          title={o.last_error}
                        >
                          {o.last_error}
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="font-mono text-xs tabular-nums">
                      {o.not_after > 0 ? formatTimestamp(o.not_after) : '—'}
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="inline-flex items-center gap-1.5">
                        <AsyncButton size="sm" variant="outline" onClick={() => renewOrder(o.id)}>
                          <ArrowsClockwise className="size-3.5" />
                          {t('acme.issue')}
                        </AsyncButton>
                        <AsyncButton
                          size="icon-sm"
                          variant="ghost"
                          onClick={async () => {
                            await api.delete(`/acme/orders/${o.id}`);
                            await load();
                          }}
                        >
                          <Trash className="text-destructive" />
                        </AsyncButton>
                      </div>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="space-y-2.5">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold">{t('acme.accounts')}</h3>
            {isAdmin && (
              <Button size="sm" variant="outline" onClick={() => setAcctOpen(true)}>
                <Plus weight="bold" className="size-3.5" />
                {t('acme.addAccount')}
              </Button>
            )}
          </div>
          <div className="overflow-hidden rounded-md border">
            <Table>
              <TableBody>
                {accounts.length === 0 ? (
                  <TableRow>
                    <TableCell className="py-6 text-center text-xs text-muted-foreground">
                      {t('acme.noAccounts')}
                    </TableCell>
                  </TableRow>
                ) : (
                  accounts.map((a) => (
                    <TableRow key={a.id}>
                      <TableCell>
                        <div className="font-medium">{a.name}</div>
                        <div className="font-mono text-2xs text-muted-foreground">{a.email}</div>
                      </TableCell>
                      <TableCell>
                        <Badge variant="secondary">{a.provider}</Badge>
                      </TableCell>
                      <TableCell className="text-right">
                        <AsyncButton
                          size="icon-sm"
                          variant="ghost"
                          onClick={async () => {
                            try {
                              await api.delete(`/acme/accounts/${a.id}`);
                              await load();
                            } catch (e) {
                              toast.error(errorMessage(e));
                            }
                          }}
                        >
                          <Trash className="text-destructive" />
                        </AsyncButton>
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </div>
        </div>

        <div className="space-y-2.5">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold">{t('acme.dnsProviders')}</h3>
            {isAdmin && (
              <Button size="sm" variant="outline" onClick={() => setDnsOpen(true)}>
                <Plus weight="bold" className="size-3.5" />
                {t('acme.addDns')}
              </Button>
            )}
          </div>
          <div className="overflow-hidden rounded-md border">
            <Table>
              <TableBody>
                {dnsList.length === 0 ? (
                  <TableRow>
                    <TableCell className="py-6 text-center text-xs text-muted-foreground">
                      {t('acme.noDns')}
                    </TableCell>
                  </TableRow>
                ) : (
                  dnsList.map((d) => (
                    <TableRow key={d.id}>
                      <TableCell className="font-medium">{d.name}</TableCell>
                      <TableCell>
                        <Badge variant="outline" className="uppercase">
                          {d.provider}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-right">
                        <AsyncButton
                          size="icon-sm"
                          variant="ghost"
                          onClick={async () => {
                            try {
                              await api.delete(`/acme/dns-providers/${d.id}`);
                              await load();
                            } catch (e) {
                              toast.error(errorMessage(e));
                            }
                          }}
                        >
                          <Trash className="text-destructive" />
                        </AsyncButton>
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </div>
        </div>
      </div>

      <Dialog open={acctOpen} onOpenChange={setAcctOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('acme.addAccount')}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <Input
              value={acctName}
              onChange={(e) => setAcctName(e.target.value)}
              placeholder={t('common.name')}
            />
            <Input
              value={acctEmail}
              onChange={(e) => setAcctEmail(e.target.value)}
              placeholder={t('acme.email')}
            />
            <NativeSelect value={acctProvider} onChange={(e) => setAcctProvider(e.target.value)}>
              <NativeSelectOption value="letsencrypt">
                Let’s Encrypt (Production)
              </NativeSelectOption>
              <NativeSelectOption value="letsencrypt_staging">
                Let’s Encrypt (Staging)
              </NativeSelectOption>
              <NativeSelectOption value="zerossl">ZeroSSL (EAB)</NativeSelectOption>
            </NativeSelect>
            {acctProvider === 'zerossl' && (
              <>
                <Input
                  value={eabKid}
                  onChange={(e) => setEabKid(e.target.value)}
                  placeholder={t('acme.eabKid')}
                />
                <Input
                  type="password"
                  value={eabHmac}
                  onChange={(e) => setEabHmac(e.target.value)}
                  placeholder={t('acme.eabHmac')}
                />
              </>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAcctOpen(false)}>
              {t('common.cancel')}
            </Button>
            <AsyncButton onClick={createAccount}>{t('common.create')}</AsyncButton>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={dnsOpen} onOpenChange={setDnsOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('acme.addDns')}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <Input
              value={dnsName}
              onChange={(e) => setDnsName(e.target.value)}
              placeholder={t('common.name')}
            />
            <NativeSelect
              value={dnsProvider}
              onChange={(e) => setDnsProvider(e.target.value as 'cloudflare' | 'aliyun' | 'dnspod')}
            >
              <NativeSelectOption value="cloudflare">Cloudflare API Token</NativeSelectOption>
              <NativeSelectOption value="aliyun">Aliyun DNS (AccessKey)</NativeSelectOption>
              <NativeSelectOption value="dnspod">
                Tencent DNSPod (TC3 SecretId/Key)
              </NativeSelectOption>
            </NativeSelect>
            {dnsProvider === 'cloudflare' ? (
              <Input
                type="password"
                value={cfToken}
                onChange={(e) => setCfToken(e.target.value)}
                placeholder="Cloudflare Zone:DNS:Edit Token"
              />
            ) : (
              <>
                <Input
                  value={keyId}
                  onChange={(e) => setKeyId(e.target.value)}
                  placeholder="AccessKeyId / SecretId"
                />
                <Input
                  type="password"
                  value={keySecret}
                  onChange={(e) => setKeySecret(e.target.value)}
                  placeholder="AccessKeySecret / SecretKey"
                />
              </>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDnsOpen(false)}>
              {t('common.cancel')}
            </Button>
            <AsyncButton onClick={createDns}>{t('common.create')}</AsyncButton>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={orderOpen} onOpenChange={setOrderOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('acme.addOrder')}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1">
              <Label className="text-xs">{t('acme.accounts')}</Label>
              <NativeSelect value={orderAcct} onChange={(e) => setOrderAcct(e.target.value)}>
                {accounts.map((a) => (
                  <NativeSelectOption key={a.id} value={String(a.id)}>
                    {a.name} ({a.provider})
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </div>
            <div className="space-y-1">
              <Label className="text-xs">{t('acme.challenge')}</Label>
              <NativeSelect
                value={orderChallenge}
                onChange={(e) => setOrderChallenge(e.target.value as 'http01' | 'dns01')}
              >
                <NativeSelectOption value="http01">HTTP-01 (Webroot)</NativeSelectOption>
                <NativeSelectOption value="dns01">DNS-01 (Wildcard Supported)</NativeSelectOption>
              </NativeSelect>
            </div>
            {orderChallenge === 'dns01' && (
              <div className="space-y-1">
                <Label className="text-xs">{t('acme.dnsProvider')}</Label>
                <NativeSelect value={orderDns} onChange={(e) => setOrderDns(e.target.value)}>
                  <NativeSelectOption value="0">—</NativeSelectOption>
                  {dnsList.map((d) => (
                    <NativeSelectOption key={d.id} value={String(d.id)}>
                      {d.name} ({d.provider})
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </div>
            )}
            <Input
              value={orderDomains}
              onChange={(e) => setOrderDomains(e.target.value)}
              placeholder={t('acme.domains')}
              className="font-mono"
            />
            <p className="text-2xs text-muted-foreground">{t('acme.wildcardHint')}</p>
            <label className="flex items-center justify-between rounded border px-3 py-2 text-xs">
              {t('acme.autoRenew')}
              <Switch checked={orderAutoRenew} onCheckedChange={setOrderAutoRenew} />
            </label>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOrderOpen(false)}>
              {t('common.cancel')}
            </Button>
            <AsyncButton onClick={createOrder}>{t('common.create')}</AsyncButton>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </CardContent>
  );
}
