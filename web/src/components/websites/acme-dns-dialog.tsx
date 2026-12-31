import { useId, useRef, useState } from 'react';
import { Plus } from '@phosphor-icons/react';
import { toast } from 'sonner';
import { AsyncButton } from '@/components/common/async-button';
import { FormField } from '@/components/common/form-section';
import { PasswordInput } from '@/components/common/password-input';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { useI18n } from '@/hooks/use-i18n';
import { api } from '@/lib/api';

export function AddDnsProvider({
  onCreated,
  disabled = false,
}: {
  onCreated: (id: number) => void;
  disabled?: boolean;
}) {
  const { t } = useI18n();
  const fieldId = useId();
  const submitButton = useRef<HTMLButtonElement>(null);
  const [saving, setSaving] = useState(false);
  const [dnsOpen, setDnsOpen] = useState(false);
  const [dnsName, setDnsName] = useState('');
  const [dnsProvider, setDnsProvider] = useState<'cloudflare' | 'aliyun' | 'dnspod'>('cloudflare');
  const [cfToken, setCfToken] = useState('');
  const [keyId, setKeyId] = useState('');
  const [keySecret, setKeySecret] = useState('');

  function resetDns() {
    setCfToken('');
    setKeyId('');
    setKeySecret('');
  }

  function changeDnsDialog(open: boolean) {
    setDnsOpen(open);
    if (!open) {
      resetDns();
      setDnsName('');
    }
  }

  async function createDns() {
    setSaving(true);
    try {
      const credentials =
        dnsProvider === 'cloudflare'
          ? { api_token: cfToken.trim() }
          : dnsProvider === 'aliyun'
            ? { access_key_id: keyId.trim(), access_key_secret: keySecret.trim() }
            : { secret_id: keyId.trim(), secret_key: keySecret.trim() };
      const { id } = await api.post<{ id: number }>('/acme/dns-providers', {
        name: dnsName.trim(),
        provider: dnsProvider,
        credentials,
      });
      toast.success(t('common.changesSaved'));
      changeDnsDialog(false);
      onCreated(id);
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <Button size="sm" variant="outline" disabled={disabled} onClick={() => setDnsOpen(true)}>
        <Plus weight="bold" className="size-3.5" />
        {t('acme.addDns')}
      </Button>

      <Dialog
        open={dnsOpen}
        onOpenChange={(open) => {
          if (!saving) changeDnsDialog(open);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('acme.addDns')}</DialogTitle>
          </DialogHeader>
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              submitButton.current?.click();
            }}
          >
            <fieldset disabled={saving} className="min-w-0 space-y-4">
              <FormField label={t('common.name')} htmlFor={`${fieldId}-name`} required>
                <Input
                  id={`${fieldId}-name`}
                  autoFocus
                  value={dnsName}
                  onChange={(e) => setDnsName(e.target.value)}
                  placeholder={t('common.name')}
                />
              </FormField>
              <FormField label={t('acme.dnsProvider')} htmlFor={`${fieldId}-provider`}>
                <NativeSelect
                  id={`${fieldId}-provider`}
                  value={dnsProvider}
                  onChange={(e) => {
                    resetDns();
                    setDnsProvider(e.target.value as typeof dnsProvider);
                  }}
                >
                  <NativeSelectOption value="cloudflare">Cloudflare API Token</NativeSelectOption>
                  <NativeSelectOption value="aliyun">Aliyun DNS (AccessKey)</NativeSelectOption>
                  <NativeSelectOption value="dnspod">
                    Tencent DNSPod (TC3 SecretId/Key)
                  </NativeSelectOption>
                </NativeSelect>
              </FormField>
              {dnsProvider === 'cloudflare' ? (
                <FormField label="API Token" htmlFor={`${fieldId}-token`} required>
                  <PasswordInput
                    id={`${fieldId}-token`}
                    autoComplete="new-password"
                    value={cfToken}
                    onChange={(e) => setCfToken(e.target.value)}
                    placeholder="Cloudflare Zone:DNS:Edit Token"
                  />
                </FormField>
              ) : (
                <>
                  <FormField label="AccessKeyId / SecretId" htmlFor={`${fieldId}-key-id`} required>
                    <Input
                      id={`${fieldId}-key-id`}
                      className="font-mono"
                      autoComplete="off"
                      value={keyId}
                      onChange={(e) => setKeyId(e.target.value)}
                      placeholder="AccessKeyId / SecretId"
                    />
                  </FormField>
                  <FormField
                    label="AccessKeySecret / SecretKey"
                    htmlFor={`${fieldId}-key-secret`}
                    required
                  >
                    <PasswordInput
                      id={`${fieldId}-key-secret`}
                      autoComplete="new-password"
                      value={keySecret}
                      onChange={(e) => setKeySecret(e.target.value)}
                      placeholder="AccessKeySecret / SecretKey"
                    />
                  </FormField>
                </>
              )}
            </fieldset>
            <DialogFooter>
              <Button
                type="button"
                disabled={saving}
                variant="outline"
                onClick={() => changeDnsDialog(false)}
              >
                {t('common.cancel')}
              </Button>
              <AsyncButton
                ref={submitButton}
                disabled={
                  !dnsName.trim() ||
                  (dnsProvider === 'cloudflare'
                    ? !cfToken.trim()
                    : !keyId.trim() || !keySecret.trim())
                }
                onClick={createDns}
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
