import { useEffect, useId, useState } from 'react';
import { ArrowsClockwise, FloppyDisk, ShieldCheck } from '@phosphor-icons/react';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/async-button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import { PasswordMfaCard } from './password-mfa-card';

interface PanelAccessConfig {
  listen: string;
  entrance: string;
  tls_enabled: boolean;
  bind_domain_enabled: boolean;
  bind_domain: string;
}

export function AccessSettingsTab() {
  const { t } = useI18n();
  const fieldId = useId();
  const [listen, setListen] = useState('0.0.0.0:18080');
  const [entrance, setEntrance] = useState('armilore');
  const [tlsEnabled, setTlsEnabled] = useState(true);
  const [bindDomainEnabled, setBindDomainEnabled] = useState(false);
  const [bindDomain, setBindDomain] = useState('');

  useEffect(() => {
    let active = true;
    api
      .get<PanelAccessConfig>('/panel/access')
      .then((acc) => {
        if (!active) return;
        setListen(acc.listen);
        setEntrance(acc.entrance);
        setTlsEnabled(acc.tls_enabled);
        setBindDomainEnabled(acc.bind_domain_enabled);
        setBindDomain(acc.bind_domain);
      })
      .catch((err: unknown) => {
        if (active) toast.error(errorMessage(err));
      });
    return () => {
      active = false;
    };
  }, []);

  async function saveAccess() {
    try {
      const res = await api.put<{ restart_required: boolean }>('/panel/access', {
        listen,
        entrance,
        tls_enabled: tlsEnabled,
        bind_domain_enabled: bindDomainEnabled,
        bind_domain: bindDomain,
      });
      toast.success(res.restart_required ? t('set.savedRestart') : t('common.save'));
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  async function regenerateCert() {
    try {
      await api.post('/panel/cert', { action: 'regenerate_self_signed' });
      toast.success(t('set.certRegenerated'));
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  return (
    <div className="grid grid-cols-1 gap-grid xl:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle>
            <ShieldCheck className="size-4 text-primary" />
            {t('set.access')}
          </CardTitle>
          <AsyncButton size="sm" onClick={saveAccess}>
            <FloppyDisk className="size-4" />
            {t('common.save')}
          </AsyncButton>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center justify-between gap-4 rounded-md border bg-muted p-3.5">
            <div>
              <div className="font-medium">{t('set.https')}</div>
              <div className="mt-0.5 text-xs text-muted-foreground">{t('set.httpsDesc')}</div>
            </div>
            <Switch checked={tlsEnabled} onCheckedChange={setTlsEnabled} />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <Label
                htmlFor={`${fieldId}-listen`}
                className="mb-1 text-xs font-normal text-muted-foreground"
              >
                {t('set.listen')}
              </Label>
              <Input
                id={`${fieldId}-listen`}
                value={listen}
                onChange={(e) => setListen(e.target.value)}
                className="font-mono tabular-nums"
              />
            </div>
            <div>
              <Label
                htmlFor={`${fieldId}-entrance`}
                className="mb-1 text-xs font-normal text-muted-foreground"
              >
                {t('set.entrance')}
              </Label>
              <Input
                id={`${fieldId}-entrance`}
                value={entrance}
                onChange={(e) => setEntrance(e.target.value)}
                className="font-mono tabular-nums"
              />
            </div>
          </div>

          <div className="flex items-center justify-between gap-4 pt-1">
            <span className="text-sm font-medium">{t('set.bindDomain')}</span>
            <Switch checked={bindDomainEnabled} onCheckedChange={setBindDomainEnabled} />
          </div>

          {bindDomainEnabled && (
            <Input
              value={bindDomain}
              onChange={(e) => setBindDomain(e.target.value)}
              placeholder="panel.example.com"
            />
          )}

          <div className="flex flex-wrap gap-2 border-t pt-4">
            <AsyncButton
              variant="outline"
              size="sm"
              confirm={{
                title: t('set.regenCertTitle'),
                description: t('set.regenCertDesc'),
                confirmText: t('set.regenCertConfirm'),
                destructive: true,
              }}
              onClick={regenerateCert}
            >
              <ArrowsClockwise weight="regular" className="size-4" />
              {t('set.regenCert')}
            </AsyncButton>
          </div>
        </CardContent>
      </Card>

      <PasswordMfaCard isAdmin />
    </div>
  );
}
