import { useCallback, useId, useRef, useState } from 'react';
import { Plus, Trash } from '@phosphor-icons/react';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/common/async-button';
import { FormField } from '@/components/common/form-section';
import { PasswordInput } from '@/components/common/password-input';
import { Badge } from '@/components/ui/badge';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import type { CertificateListProps } from './certificate-list';
import {
  Dialog,
  DialogContent,
  DialogBody,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { AddDnsProvider } from './acme-dns-dialog';
import { AcmeOrders } from './acme-orders';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { Table, TableBody, TableCell, TableRow } from '@/components/ui/table';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';

import type { Website } from './types';
import { ACME_PROVIDERS, acmeProviderName, type AcmeAccount, type AcmeDns } from './acme';

interface Props {
  list: CertificateListProps;
  sites: Website[];
  onUpload: () => void;
}

export function AcmeTab({ list, sites, onUpload }: Props) {
  const [manager, setManager] = useState<'accounts' | 'dns'>();
  const { t } = useI18n();
  const fieldId = useId();
  const submitAccount = useRef<HTMLButtonElement>(null);
  const [accounts, setAccounts] = useState<AcmeAccount[]>([]);
  const [dnsList, setDnsList] = useState<AcmeDns[]>([]);

  const [acctOpen, setAcctOpen] = useState(false);
  const [savingAccount, setSavingAccount] = useState(false);
  const [acctName, setAcctName] = useState('');
  const [acctEmail, setAcctEmail] = useState('');
  const [acctProvider, setAcctProvider] = useState('letsencrypt');
  const [eabKid, setEabKid] = useState('');
  const [eabHmac, setEabHmac] = useState('');

  const loadAccounts = useCallback(async (read: PollFetcher) => {
    const [accounts, providers] = await Promise.all([
      read<AcmeAccount[]>('/acme/accounts'),
      read<AcmeDns[]>('/acme/dns-providers'),
    ]);
    setAccounts(accounts);
    setDnsList(providers);
  }, []);
  const { refresh, loadError, loading } = usePolling(loadAccounts, {
    pollMs: 0,
    delayMs: 0,
  });

  function resetEab() {
    setEabKid('');
    setEabHmac('');
  }
  function changeAccountDialog(open: boolean) {
    setAcctOpen(open);
    if (!open) {
      resetEab();
      setAcctName('');
      setAcctEmail('');
    }
  }
  async function createAccount() {
    setSavingAccount(true);
    try {
      await api.post('/acme/accounts', {
        name: acctName.trim(),
        email: acctEmail.trim(),
        provider: acctProvider,
        eab_kid: eabKid.trim(),
        eab_hmac: eabHmac.trim(),
      });
      toast.success(t('common.changesSaved'));
      changeAccountDialog(false);
      refresh();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setSavingAccount(false);
    }
  }

  return (
    <>
      {loadError && (
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center gap-2">
            <span className="min-w-0 flex-1 break-words">{loadError}</span>
            <Button size="sm" variant="outline" onClick={() => refresh()}>
              {t('common.refresh')}
            </Button>
          </AlertDescription>
        </Alert>
      )}
      <AcmeOrders
        sites={sites}
        accounts={accounts}
        dnsList={dnsList}
        list={list}
        onRefresh={refresh}
        onApplyWithoutAccount={() => setManager('accounts')}
        tools={
          <>
            <Button variant="outline" onClick={onUpload}>
              {t('web.addCert')}
            </Button>
            <Button variant="outline" onClick={() => setManager('accounts')}>
              {t('acme.accounts')}
            </Button>
            <Button variant="outline" onClick={() => setManager('dns')}>
              {t('acme.dnsProviders')}
            </Button>
          </>
        }
      />
      <Dialog
        open={!!manager}
        onOpenChange={(open) => {
          if (!open) setManager(undefined);
        }}
      >
        <DialogContent drawer aria-describedby={undefined}>
          <DialogHeader>
            <DialogTitle>
              {t(manager === 'dns' ? 'acme.dnsProviders' : 'acme.accounts')}
            </DialogTitle>
          </DialogHeader>
          <DialogBody>
            {manager === 'accounts' ? (
              <div className="space-y-3">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={loading || !!loadError}
                  onClick={() => setAcctOpen(true)}
                >
                  <Plus weight="bold" className="size-3.5" />
                  {t('acme.addAccount')}
                </Button>
                <div className="overflow-hidden rounded-md border">
                  <Table>
                    <TableBody>
                      {loadError ? (
                        <TableRow>
                          <TableCell className="py-6 text-center text-xs text-destructive">
                            {loadError}
                          </TableCell>
                        </TableRow>
                      ) : accounts.length === 0 ? (
                        <TableRow>
                          <TableCell className="py-6 text-center text-xs text-muted-foreground">
                            {loading ? t('common.loading') : t('acme.noAccounts')}
                          </TableCell>
                        </TableRow>
                      ) : (
                        accounts.map((a) => (
                          <TableRow key={a.id}>
                            <TableCell>
                              <div className="font-medium">{a.name}</div>
                              <div className="font-mono text-xs text-muted-foreground">
                                {a.email}
                              </div>
                            </TableCell>
                            <TableCell>
                              <Badge variant="secondary">{acmeProviderName(a.provider, t)}</Badge>
                            </TableCell>
                            <TableCell className="text-right">
                              <AsyncButton
                                size="icon-sm"
                                variant="ghost"
                                aria-label={t('common.delete') + ' ' + a.name}
                                confirm={{
                                  title: t('common.delete') + ' · ' + a.name,
                                  destructive: true,
                                }}
                                onClick={async () => {
                                  await api.delete(`/acme/accounts/${a.id}`);
                                  refresh();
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
            ) : (
              <div className="space-y-3">
                <AddDnsProvider onCreated={() => refresh()} disabled={loading || !!loadError} />
                <div className="overflow-hidden rounded-md border">
                  <Table>
                    <TableBody>
                      {loadError ? (
                        <TableRow>
                          <TableCell className="py-6 text-center text-xs text-destructive">
                            {loadError}
                          </TableCell>
                        </TableRow>
                      ) : dnsList.length === 0 ? (
                        <TableRow>
                          <TableCell className="py-6 text-center text-xs text-muted-foreground">
                            {loading ? t('common.loading') : t('acme.noDns')}
                          </TableCell>
                        </TableRow>
                      ) : (
                        dnsList.map((d) => (
                          <TableRow key={d.id}>
                            <TableCell className="font-medium">{d.name}</TableCell>
                            <TableCell>
                              <Badge variant="outline" className="uppercase">
                                {acmeProviderName(d.provider, t)}
                              </Badge>
                            </TableCell>
                            <TableCell className="text-right">
                              <AsyncButton
                                size="icon-sm"
                                variant="ghost"
                                aria-label={t('common.delete') + ' ' + d.name}
                                confirm={{
                                  title: t('common.delete') + ' · ' + d.name,
                                  destructive: true,
                                }}
                                onClick={async () => {
                                  await api.delete(`/acme/dns-providers/${d.id}`);
                                  refresh();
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
            )}
          </DialogBody>
        </DialogContent>
      </Dialog>

      <Dialog
        open={acctOpen}
        onOpenChange={(open) => {
          if (!savingAccount) changeAccountDialog(open);
        }}
      >
        <DialogContent className="max-w-md" showCloseButton={!savingAccount}>
          <DialogHeader>
            <DialogTitle>{t('acme.addAccount')}</DialogTitle>
          </DialogHeader>
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              submitAccount.current?.click();
            }}
          >
            <FormField label={t('common.name')} htmlFor={`${fieldId}-name`} required>
              <Input
                id={`${fieldId}-name`}
                autoFocus
                value={acctName}
                onChange={(e) => setAcctName(e.target.value)}
                placeholder={t('common.name')}
              />
            </FormField>
            <FormField label={t('acme.email')} htmlFor={`${fieldId}-email`} required>
              <Input
                id={`${fieldId}-email`}
                type="email"
                value={acctEmail}
                onChange={(e) => setAcctEmail(e.target.value)}
                placeholder={t('acme.email')}
              />
            </FormField>
            <FormField label={t('acme.accounts')} htmlFor={`${fieldId}-provider`}>
              <NativeSelect
                id={`${fieldId}-provider`}
                value={acctProvider}
                onChange={(e) => {
                  resetEab();
                  setAcctProvider(e.target.value);
                }}
              >
                {ACME_PROVIDERS.map((provider) => (
                  <NativeSelectOption value={provider} key={provider}>
                    {acmeProviderName(provider, t)}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </FormField>
            {acctProvider === 'zerossl' && (
              <>
                <FormField label={t('acme.eabKid')} htmlFor={`${fieldId}-kid`} required>
                  <Input
                    id={`${fieldId}-kid`}
                    className="font-mono"
                    value={eabKid}
                    onChange={(e) => setEabKid(e.target.value)}
                    placeholder={t('acme.eabKid')}
                  />
                </FormField>
                <FormField label={t('acme.eabHmac')} htmlFor={`${fieldId}-hmac`} required>
                  <PasswordInput
                    id={`${fieldId}-hmac`}
                    autoComplete="new-password"
                    value={eabHmac}
                    onChange={(e) => setEabHmac(e.target.value)}
                    placeholder={t('acme.eabHmac')}
                  />
                </FormField>
              </>
            )}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={savingAccount}
                onClick={() => changeAccountDialog(false)}
              >
                {t('common.cancel')}
              </Button>
              <AsyncButton
                ref={submitAccount}
                disabled={
                  !acctName.trim() ||
                  !acctEmail.includes('@') ||
                  (acctProvider === 'zerossl' && (!eabHmac.trim() || !eabKid.trim()))
                }
                onClick={createAccount}
              >
                {t('common.create')}
              </AsyncButton>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
