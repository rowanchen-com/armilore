import { useId, useRef, useState } from 'react';
import { Plus } from '@phosphor-icons/react';
import { toast } from 'sonner';
import { AsyncButton } from '@/components/common/async-button';
import { FormField } from '@/components/common/form-section';
import { CredentialUsername, PasswordInput } from '@/components/common/password-input';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogBody,
  DialogFooter,
  DialogHeader,
  DialogPresence,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { useI18n } from '@/hooks/use-i18n';
import { api } from '@/lib/api';

import { DNS_FIELDS, acmeProviderName, type DnsProvider, type AcmeDns } from './acme';

export function DnsAccountAction({
  account,
  onSaved,
  inline = false,
  disabled = false,
}: {
  account?: AcmeDns;
  onSaved: (id: number) => void;
  inline?: boolean;
  disabled?: boolean;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        type="button"
        variant={account ? 'ghost' : inline ? 'outline' : 'default'}
        size={account || inline ? 'sm' : 'default'}
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        {!account && <Plus weight="bold" />}
        {t(account ? 'common.edit' : 'acme.addDns')}
      </Button>
      <DialogPresence>
        {open && (
          <DnsAccountDialog account={account} onSaved={onSaved} close={() => setOpen(false)} />
        )}
      </DialogPresence>
    </>
  );
}

function DnsAccountDialog({
  account,
  onSaved,
  close,
}: {
  account?: AcmeDns;
  onSaved: (id: number) => void;
  close: () => void;
}) {
  const { t } = useI18n();
  const fieldId = useId();
  const submitButton = useRef<HTMLButtonElement>(null);
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState(account?.name ?? '');
  const [provider, setProvider] = useState<DnsProvider>(account?.provider ?? 'cloudflare');
  const [credentials, setCredentials] = useState<Record<string, string>>({});
  const fields = Object.entries(DNS_FIELDS[provider]);
  const missing =
    (!account && fields.some(([key]) => key !== 'zone_id' && !credentials[key]?.trim())) ||
    (!!credentials.endpoint?.trim() && !(credentials.api_token || credentials.api_key)?.trim());

  async function save() {
    setSaving(true);
    try {
      const body = { name: name.trim(), provider, credentials };
      const { id } = account
        ? await api.put<{ id: number }>(`/acme/dns-providers/${account.id}`, body)
        : await api.post<{ id: number }>('/acme/dns-providers', body);
      toast.success(t('common.changesSaved'));
      close();
      onSaved(id);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) close();
      }}
    >
      <DialogContent drawer showCloseButton={!saving} aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>{t(account ? 'acme.editDns' : 'acme.addDns')}</DialogTitle>
        </DialogHeader>
        <form
          className="flex min-h-0 flex-1 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            event.stopPropagation();
            submitButton.current?.click();
          }}
        >
          <DialogBody>
            <fieldset disabled={saving} className="min-w-0 space-y-5">
              <CredentialUsername value={name} />
              <FormField label={t('common.name')} htmlFor={fieldId + '-name'} required>
                <Input
                  id={fieldId + '-name'}
                  autoFocus
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </FormField>
              <FormField label={t('acme.provider')} htmlFor={fieldId + '-provider'}>
                <NativeSelect
                  id={fieldId + '-provider'}
                  value={provider}
                  disabled={!!account}
                  onChange={(e) => {
                    setProvider(e.target.value as DnsProvider);
                    setCredentials({});
                  }}
                >
                  {Object.keys(DNS_FIELDS).map((id) => (
                    <NativeSelectOption value={id} key={id}>
                      {acmeProviderName(id, t)}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </FormField>
              {account && <p className="text-sm text-muted-foreground">{t('acme.keepDns')}</p>}
              {fields.map(([key, label]) => {
                const visible = [
                  'zone',
                  'zone_id',
                  'server_id',
                  'zid',
                  'client_id',
                  'client_ip',
                  'email',
                  'endpoint',
                  'username',
                  'api_user',
                ].includes(key);
                const Control = visible ? Input : PasswordInput;
                return (
                  <FormField
                    key={key}
                    label={label}
                    htmlFor={fieldId + key}
                    required={!account && key !== 'zone_id'}
                    hint={
                      key === 'zone_id' && !account
                        ? t('acme.zoneHint')
                        : key === 'endpoint'
                          ? t('acme.endpointHint')
                          : undefined
                    }
                  >
                    <Control
                      id={fieldId + key}
                      type={key === 'endpoint' ? 'url' : key === 'email' ? 'email' : undefined}
                      placeholder={
                        key === 'zone'
                          ? 'example.org'
                          : key === 'endpoint'
                            ? 'https://…'
                            : undefined
                      }
                      autoComplete={visible ? 'off' : 'new-password'}
                      value={credentials[key] ?? ''}
                      onChange={(e) => setCredentials({ ...credentials, [key]: e.target.value })}
                    />
                  </FormField>
                );
              })}
            </fieldset>
          </DialogBody>
          <DialogFooter>
            <Button type="button" disabled={saving} variant="outline" onClick={close}>
              {t('common.cancel')}
            </Button>
            <AsyncButton
              ref={submitButton}
              disabled={saving || !name.trim() || missing}
              onClick={save}
            >
              {t(account ? 'common.save' : 'common.create')}
            </AsyncButton>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
