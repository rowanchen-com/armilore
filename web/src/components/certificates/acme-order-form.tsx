import { useId, useRef, useState } from 'react';
import { toast } from 'sonner';
import { AsyncButton } from '@/components/common/async-button';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Switch } from '@/components/ui/switch';
import { useI18n } from '@/hooks/use-i18n';
import { api } from '@/lib/api';
import { DomainRows } from '@/components/websites/domain-rows';
import { ACME_DOMAIN_LIMIT, domainValues } from '@/components/websites/domain-values';
import type { Website } from '@/components/websites/types';
import { DnsAccountAction } from './acme-dns-dialog';
import { DeploymentPicker } from './acme-deployment';
import {
  acmeProviderName,
  namesOf,
  siteSelection,
  useDeployment,
  validLead,
  type AcmeAccount,
  type AcmeDns,
} from './acme';

interface Policy {
  auto: boolean;
  days: string;
}

export function RenewalFields({
  value,
  onChange,
}: {
  value: Policy;
  onChange: (value: Policy) => void;
}) {
  const { t } = useI18n();
  return (
    <div className="space-y-2 rounded-md border p-3">
      <label className="flex items-center justify-between text-sm font-medium">
        {t('acme.autoRenew')}
        <Switch checked={value.auto} onCheckedChange={(auto) => onChange({ ...value, auto })} />
      </label>
      {value.auto && (
        <>
          <label className="flex items-center justify-between gap-2 text-sm">
            {t('acme.lead')}
            <Input
              className="w-24"
              type="number"
              min={7}
              max={60}
              value={value.days}
              aria-invalid={!validLead(value.days)}
              onChange={(e) => onChange({ ...value, days: e.target.value })}
            />
          </label>
          <p className="text-xs leading-relaxed text-muted-foreground">{t('acme.scheduleHint')}</p>
        </>
      )}
    </div>
  );
}

export function AcmeOrderForm({
  sites,
  accounts,
  dnsList,
  initialDomains = [],
  onDnsCreated,
  onClose,
  onCreated,
}: {
  sites: Website[];
  accounts: AcmeAccount[];
  dnsList: AcmeDns[];
  initialDomains?: string[];
  onDnsCreated: () => void;
  onClose: () => void;
  onCreated: (id: number | null, title: string) => void;
}) {
  const { t } = useI18n();
  const field = useId();
  const submitButton = useRef<HTMLButtonElement>(null);
  const [orderAcct, setOrderAcct] = useState(() =>
    String((accounts.find((a) => a.provider !== 'letsencrypt_staging') ?? accounts[0])?.id ?? ''),
  );
  const staging = accounts.find((a) => a.id === +orderAcct)?.provider === 'letsencrypt_staging';
  const [orderDns, setOrderDns] = useState(String(dnsList[0]?.id ?? ''));
  const [orderDomains, setOrderDomains] = useState(initialDomains.length ? initialDomains : ['']);
  const { candidates, selected, setSelected, confirmReplace } = useDeployment(sites, staging);
  const [orderChallenge, setOrderChallenge] = useState<'http01' | 'dns01' | 'manual_dns01'>(
    initialDomains.some((domain) => domain.startsWith('*.')) ? 'dns01' : 'http01',
  );
  const [keyType, setKeyType] = useState('ecdsa_p256');
  const [servers, setServers] = useState(['', '']);
  const [skip, setSkip] = useState(false);
  const [noAlias, setNoAlias] = useState(false);
  const manualDns = orderChallenge === 'manual_dns01';
  const [policy, setPolicy] = useState<Policy>({ auto: true, days: '30' });
  const [saving, setSaving] = useState(false);
  const bound = Array.from(new Set(selected.flatMap(namesOf)));
  const manual = domainValues(orderDomains, 'acme', bound);
  const domains = [...bound, ...manual.names.filter(Boolean)];
  const needsDns = orderChallenge === 'http01' && domains.some((d) => d.startsWith('*.'));
  const disabled =
    saving ||
    !accounts.some((a) => a.id === +orderAcct) ||
    domains.length === 0 ||
    !manual.valid ||
    domains.length > ACME_DOMAIN_LIMIT ||
    needsDns ||
    (orderChallenge === 'dns01' && !dnsList.some((d) => d.id === +orderDns)) ||
    (!manualDns && policy.auto && !validLead(policy.days));
  async function submit(issue: boolean) {
    if (disabled) return;
    setSaving(true);
    try {
      const { task_id } = await api.post<{ task_id: number | null }>('/acme/orders', {
        account_id: +orderAcct,
        dns_provider_id: orderChallenge === 'dns01' ? +orderDns : 0,
        domains,
        challenge_type: orderChallenge,
        options: {
          key_type: keyType,
          ...(orderChallenge === 'http01'
            ? {}
            : {
                nameservers: servers.map((v) => v.trim()).filter(Boolean),
                skip_propagation: skip,
                disable_cname: noAlias,
              }),
        },
        auto_renew: !manualDns && policy.auto,
        renew_before_days: validLead(policy.days) ? +policy.days : 30,
        issue_now: issue,
        sites: siteSelection(selected),
      });
      toast.success(t(issue ? 'acme.issued' : 'acme.saved'));
      onCreated(task_id, domains.join(', '));
    } finally {
      setSaving(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogContent drawer showCloseButton={!saving} aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>{t('acme.addOrder')}</DialogTitle>
        </DialogHeader>
        <form
          className="flex min-h-0 flex-1 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            submitButton.current?.click();
          }}
        >
          <DialogBody>
            <fieldset disabled={saving} className="min-w-0 space-y-5">
              <div className="space-y-1">
                <Label htmlFor={field + 'account'} className="text-xs">
                  {t('acme.accounts')}
                </Label>
                <NativeSelect
                  id={field + 'account'}
                  value={orderAcct}
                  onChange={(e) => setOrderAcct(e.target.value)}
                >
                  {accounts.map((a) => (
                    <NativeSelectOption key={a.id} value={String(a.id)}>
                      {a.name} ({acmeProviderName(a.provider, t)})
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </div>
              <div className="space-y-1">
                {staging && (
                  <p role="alert" className="text-xs text-destructive">
                    {t('cert.stagingHint')}
                  </p>
                )}
                <Label htmlFor={field + 'challenge'} className="text-xs">
                  {t('acme.challenge')}
                </Label>
                <NativeSelect
                  id={field + 'challenge'}
                  value={orderChallenge}
                  onChange={(e) => setOrderChallenge(e.target.value as typeof orderChallenge)}
                >
                  <NativeSelectOption value="http01">HTTP-01 (Webroot)</NativeSelectOption>
                  <NativeSelectOption value="dns01">DNS-01 (*.example.com)</NativeSelectOption>
                  <NativeSelectOption value="manual_dns01">
                    {t('acme.manualDns')}
                  </NativeSelectOption>
                </NativeSelect>
              </div>
              {orderChallenge === 'dns01' && (
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-1">
                    <Label htmlFor={field + 'dns'} className="text-xs">
                      {t('acme.dnsProvider')}
                    </Label>
                    <DnsAccountAction
                      inline
                      onSaved={(id) => {
                        setOrderDns(String(id));
                        onDnsCreated();
                      }}
                    />
                  </div>
                  <NativeSelect
                    id={field + 'dns'}
                    disabled={saving || !dnsList.length}
                    value={orderDns}
                    onChange={(e) => setOrderDns(e.target.value)}
                  >
                    <NativeSelectOption value="" hidden>
                      {t('acme.dnsProvider')}
                    </NativeSelectOption>
                    {dnsList.map((d) => (
                      <NativeSelectOption key={d.id} value={String(d.id)}>
                        {d.name} ({acmeProviderName(d.provider, t)})
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                </div>
              )}
              <DeploymentPicker sites={candidates} selected={selected} onChange={setSelected} />
              {selected.length > 0 && (
                <div className="space-y-1 text-sm">
                  <div className="text-xs text-muted-foreground">
                    {t('web.certSan')} · {domains.length}/{ACME_DOMAIN_LIMIT}
                  </div>
                  <div className="max-h-24 overflow-y-auto wrap-anywhere">{bound.join(' · ')}</div>
                </div>
              )}
              <DomainRows
                label={t(selected.length ? 'web.aliases' : 'acme.domains')}
                values={orderDomains}
                onChange={setOrderDomains}
                issues={manual.issues}
                limit={ACME_DOMAIN_LIMIT}
                limitMessage={t('acme.domainLimit')}
                placeholder={orderChallenge === 'dns01' ? '*.example.com' : 'example.com'}
              />
              {domains.length > ACME_DOMAIN_LIMIT && (
                <p className="text-xs text-destructive">{t('acme.domainLimit')}</p>
              )}
              {orderChallenge === 'http01' && (
                <p
                  className={
                    needsDns ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'
                  }
                >
                  {t(needsDns ? 'acme.wildcardHint' : 'acme.httpHint')}
                </p>
              )}
              {orderChallenge === 'dns01' && !dnsList.length && (
                <p className="text-xs text-destructive">{t('acme.noDns')}</p>
              )}
              <label className="grid gap-1.5 text-sm">
                {t('cert.algorithm')}
                <NativeSelect value={keyType} onChange={(e) => setKeyType(e.target.value)}>
                  <NativeSelectOption value="ecdsa_p256">ECDSA P-256</NativeSelectOption>
                  <NativeSelectOption value="ecdsa_p384">ECDSA P-384</NativeSelectOption>
                  {[2048, 3072, 4096].map((bits) => (
                    <NativeSelectOption key={bits} value={'rsa_' + bits}>
                      RSA {bits}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </label>
              {orderChallenge !== 'http01' && (
                <div className="space-y-3 rounded-xl border p-3 text-sm">
                  {[t('acme.primaryDns'), t('acme.secondaryDns')].map((label, i) => (
                    <label className="grid gap-1" key={label}>
                      {label}
                      <Input
                        placeholder={i ? '8.8.8.8' : '1.1.1.1'}
                        value={servers[i]}
                        onChange={(e) =>
                          setServers(servers.map((v, index) => (index === i ? e.target.value : v)))
                        }
                      />
                    </label>
                  ))}
                  <label className="flex items-center justify-between gap-2">
                    {t('acme.noCname')}
                    <Switch checked={noAlias} onCheckedChange={setNoAlias} />
                  </label>
                  <label className="flex items-center justify-between gap-2">
                    {t('acme.skip')}
                    <Switch checked={skip} onCheckedChange={setSkip} />
                  </label>
                </div>
              )}
              {manualDns ? (
                <p className="text-sm text-muted-foreground">{t('acme.dnsInstructions')}</p>
              ) : (
                <RenewalFields value={policy} onChange={setPolicy} />
              )}
            </fieldset>
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={saving} onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <AsyncButton
              confirm={confirmReplace}
              disabled={disabled}
              variant="outline"
              onClick={() => submit(false)}
            >
              {t('acme.saveOnly')}
            </AsyncButton>
            <AsyncButton
              ref={submitButton}
              confirm={confirmReplace}
              disabled={disabled}
              onClick={() => submit(true)}
            >
              {t('acme.start')}
            </AsyncButton>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
