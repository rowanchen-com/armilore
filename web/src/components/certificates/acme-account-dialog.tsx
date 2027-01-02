import { useId, useRef, useState } from 'react';
import { Plus } from '@phosphor-icons/react';
import { toast } from 'sonner';
import { AsyncButton } from '@/components/common/async-button';
import { FormField } from '@/components/common/form-section';
import { PasswordInput } from '@/components/common/password-input';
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
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import { ACME_PROVIDERS, acmeProviderName } from './acme';

export function AddAcmeAccount({ refresh }: { refresh: () => void }) {
  const { t } = useI18n();
  const fieldId = useId();
  const submitAccount = useRef<HTMLButtonElement>(null);
  const [acctOpen, setAcctOpen] = useState(false);
  const [savingAccount, setSavingAccount] = useState(false);
  const [acctName, setAcctName] = useState('');
  const [acctEmail, setAcctEmail] = useState('');
  const [acctProvider, setAcctProvider] = useState('letsencrypt');
  const [directory, setDirectory] = useState('');
  const eabRequired = ['google', 'zerossl'].includes(acctProvider);
  const [eabKid, setEabKid] = useState('');
  const [eabHmac, setEabHmac] = useState('');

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
        directory_url: acctProvider === 'custom' ? directory.trim() : '',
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
      <Button onClick={() => setAcctOpen(true)}>
        <Plus weight="bold" />
        {t('acme.addAccount')}
      </Button>
      <Dialog
        open={acctOpen}
        onOpenChange={(open) => {
          if (!savingAccount) changeAccountDialog(open);
        }}
      >
        <DialogContent drawer showCloseButton={!savingAccount} aria-describedby={undefined}>
          <DialogHeader>
            <DialogTitle>{t('acme.addAccount')}</DialogTitle>
          </DialogHeader>
          <form
            className="flex min-h-0 flex-1 flex-col"
            onSubmit={(event) => {
              event.preventDefault();
              submitAccount.current?.click();
            }}
          >
            <DialogBody>
              <fieldset className="min-w-0 space-y-4" disabled={savingAccount}>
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
                    autoComplete="username"
                    value={acctEmail}
                    onChange={(e) => setAcctEmail(e.target.value)}
                    placeholder={t('acme.email')}
                  />
                </FormField>
                <FormField label={t('acme.provider')} htmlFor={`${fieldId}-provider`}>
                  <NativeSelect
                    id={`${fieldId}-provider`}
                    value={acctProvider}
                    onChange={(e) => {
                      resetEab();
                      setAcctProvider(e.target.value);
                    }}
                  >
                    {ACME_PROVIDERS.map((provider) => (
                      <NativeSelectOption
                        value={provider}
                        key={provider}
                        disabled={provider === 'buypass'}
                      >
                        {acmeProviderName(provider, t)}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                </FormField>
                {acctProvider === 'custom' && (
                  <FormField label={t('acme.custom')} htmlFor={fieldId + '-directory'} required>
                    <Input
                      type="url"
                      required
                      id={fieldId + '-directory'}
                      placeholder="https://ca.example.org/directory"
                      value={directory}
                      onChange={(e) => setDirectory(e.target.value)}
                    />
                  </FormField>
                )}
                {(eabRequired || acctProvider === 'custom') && (
                  <>
                    <FormField
                      label={t('acme.eabKid')}
                      htmlFor={`${fieldId}-kid`}
                      required={eabRequired}
                    >
                      <Input
                        id={`${fieldId}-kid`}
                        className="font-mono"
                        value={eabKid}
                        onChange={(e) => setEabKid(e.target.value)}
                        placeholder={t('acme.eabKid')}
                      />
                    </FormField>
                    <FormField
                      label={t('acme.eabHmac')}
                      htmlFor={`${fieldId}-hmac`}
                      required={eabRequired}
                    >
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
              </fieldset>
            </DialogBody>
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
                  (acctProvider === 'custom' && !directory.startsWith('https://')) ||
                  ((eabRequired || !!eabHmac.trim() || !!eabKid.trim()) &&
                    (!eabHmac.trim() || !eabKid.trim()))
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
