import { useState } from 'react';
import { Plus } from '@phosphor-icons/react';
import { toast } from 'sonner';
import { AsyncButton } from '@/components/common/async-button';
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
      toast.success(t('common.create'));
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
          <fieldset disabled={saving} className="min-w-0 space-y-3">
            <Input
              value={dnsName}
              onChange={(e) => setDnsName(e.target.value)}
              placeholder={t('common.name')}
            />
            <NativeSelect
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
            {dnsProvider === 'cloudflare' ? (
              <Input
                type="password"
                autoComplete="new-password"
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
                  autoComplete="new-password"
                  value={keySecret}
                  onChange={(e) => setKeySecret(e.target.value)}
                  placeholder="AccessKeySecret / SecretKey"
                />
              </>
            )}
          </fieldset>
          <DialogFooter>
            <Button disabled={saving} variant="outline" onClick={() => changeDnsDialog(false)}>
              {t('common.cancel')}
            </Button>
            <AsyncButton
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
        </DialogContent>
      </Dialog>
    </>
  );
}
