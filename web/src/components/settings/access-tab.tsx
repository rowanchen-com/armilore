import { useEffect, useId, useState } from 'react';
import { FloppyDisk, ShieldCheck } from '@phosphor-icons/react';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/common/async-button';
import { FormField } from '@/components/common/form-section';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import { getCachedResponse, setCachedResponse } from '@/lib/query-cache';
import { validDomain, validListener } from '@/lib/network';
import { PanelCertificate } from './panel-certificate';
import { PasswordMfaCard } from './password-mfa-card';

interface PanelAccessConfig {
  listen: string;
  entrance: string;
  tls_enabled: boolean;
  bind_domain_enabled: boolean;
  bind_domain: string;
}

interface AccessState extends PanelAccessConfig {
  restart_required: boolean;
}

export function AccessSettingsTab() {
  const { t } = useI18n();
  const [initial, setInitial] = useState<AccessState | undefined>(() =>
    getCachedResponse<AccessState>('/panel/access'),
  );
  const [failure, setFailure] = useState('');
  const [attempt, retry] = useState(0);

  useEffect(() => {
    let active = true;
    const warm = attempt === 0 && getCachedResponse<AccessState>('/panel/access') !== undefined;
    void api.get<AccessState>('/panel/access', warm).then(
      (config) => {
        if (active) {
          setCachedResponse('/panel/access', config);
          setInitial(config);
        }
      },
      (error: unknown) => {
        if (active) setFailure(errorMessage(error));
      },
    );
    return () => {
      active = false;
    };
  }, [attempt]);

  return (
    <div className="grid grid-cols-1 gap-grid xl:grid-cols-2">
      {initial ? (
        <AccessForm initial={initial} />
      ) : (
        <Card>
          <CardHeader>
            <CardTitle>{t('set.access')}</CardTitle>
          </CardHeader>
          <CardContent>
            {failure ? (
              <div className="flex flex-wrap items-center gap-2" role="alert">
                <span className="text-sm text-destructive wrap-anywhere">{failure}</span>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setFailure('');
                    retry((n) => n + 1);
                  }}
                >
                  {t('common.refresh')}
                </Button>
              </div>
            ) : (
              <Spinner aria-label={t('common.loading')} />
            )}
          </CardContent>
        </Card>
      )}
      <PasswordMfaCard isAdmin />
    </div>
  );
}

function AccessForm({ initial }: { initial: AccessState }) {
  const { t } = useI18n();
  const fieldId = useId();
  const [saved, setSaved] = useState<AccessState>(initial);
  const [listen, setListen] = useState(initial.listen);
  const [entrance, setEntrance] = useState(initial.entrance);
  const [tlsEnabled, setTlsEnabled] = useState(initial.tls_enabled);
  const [bindDomainEnabled, setBindDomainEnabled] = useState(initial.bind_domain_enabled);
  const [bindDomain, setBindDomain] = useState(initial.bind_domain);
  const [moved, setMoved] = useState('');
  const [saving, setSaving] = useState(false);

  const address = listen.trim();
  const slug = entrance.trim().replace(/^\/+|\/+$/g, '');
  const domain = bindDomain.trim().toLowerCase();
  const pathChanged = slug !== saved.entrance;
  const domainChanged =
    bindDomainEnabled !== saved.bind_domain_enabled ||
    (bindDomainEnabled && domain !== saved.bind_domain.toLowerCase());
  const listenerChanged = address !== saved.listen || tlsEnabled !== saved.tls_enabled;
  const validAddress = validListener(address);
  const validPath = !pathChanged || /^[a-zA-Z0-9_-]{6,64}$/.test(slug);
  const validHost = !bindDomainEnabled || validDomain(domain);
  const changed = pathChanged || domainChanged || listenerChanged;
  const canSave = changed && validAddress && validPath && validHost;
  const target = new URL(window.location.origin);
  if (bindDomainEnabled && validHost) target.hostname = domain;
  if (validPath) target.pathname = '/' + slug + '/';
  const crossHost = target.origin !== window.location.origin;
  const moves = pathChanged || (domainChanged && crossHost);

  const confirm =
    moves || listenerChanged
      ? {
          title: t('set.access'),
          description: [
            moves && t('set.addressNow'),
            crossHost && t('set.domainNow'),
            moves && target.href,
            listenerChanged && t('set.listenerPending'),
            listenerChanged && (tlsEnabled ? 'HTTPS' : 'HTTP') + ' · ' + address,
          ]
            .filter(Boolean)
            .join('\n'),
          confirmText: t('common.save'),
        }
      : undefined;

  async function saveAccess() {
    if (!canSave) return;
    const patch: Partial<PanelAccessConfig> = {};
    if (address !== saved.listen) patch.listen = address;
    if (pathChanged) patch.entrance = slug;
    if (tlsEnabled !== saved.tls_enabled) patch.tls_enabled = tlsEnabled;
    if (domainChanged) {
      patch.bind_domain_enabled = bindDomainEnabled;
      if (bindDomainEnabled) patch.bind_domain = domain;
    }
    setSaving(true);
    try {
      const { config, restart_required } = await api.put<{
        config: PanelAccessConfig;
        restart_required: boolean;
      }>('/panel/access', patch);
      setSaved({ ...config, restart_required });
      setListen(config.listen);
      setEntrance(config.entrance);
      setTlsEnabled(config.tls_enabled);
      setBindDomainEnabled(config.bind_domain_enabled);
      setBindDomain(config.bind_domain);
      if (moves) {
        // Never send the admin to a different host automatically.
        if (crossHost) setMoved(target.href);
        else window.location.replace(target.href);
        return;
      }
      toast.success(t(restart_required ? 'set.savedRestart' : 'set.accessSaved'));
    } finally {
      setSaving(false);
    }
  }

  if (moved) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>{t('set.newAccess')}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <a
            href={moved}
            rel="noreferrer"
            className="select-all font-mono text-primary underline wrap-anywhere"
          >
            {moved}
          </a>
          <p>{t('set.domainNow')}</p>
          {saved.restart_required && <p>{t('set.listenerPending')}</p>}
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <ShieldCheck className="size-4 text-primary" />
          {t('set.access')}
        </CardTitle>
        <AsyncButton size="sm" onClick={saveAccess} confirm={confirm} disabled={!canSave || saving}>
          <FloppyDisk className="size-4" />
          {t('common.save')}
        </AsyncButton>
      </CardHeader>
      <CardContent>
        <fieldset className="min-w-0 space-y-4" disabled={saving}>
          {saved.restart_required && (
            <p className="rounded-md bg-muted p-3 text-sm" role="status">
              {t('set.listenerPending')}
            </p>
          )}
          <div className="flex items-center justify-between gap-4 rounded-lg border border-border/80 bg-muted/25 p-3.5">
            <div>
              <div className="text-sm font-medium">{t('set.https')}</div>
              <div className="mt-0.5 text-xs text-muted-foreground">{t('set.httpsDesc')}</div>
            </div>
            <Switch
              aria-label={t('set.https')}
              checked={tlsEnabled}
              onCheckedChange={setTlsEnabled}
            />
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <FormField
              label={t('set.listen')}
              htmlFor={`${fieldId}-listen`}
              error={!validAddress ? t('set.listenHint') : undefined}
              errorId={fieldId + '-address-hint'}
            >
              <Input
                id={`${fieldId}-listen`}
                value={listen}
                aria-invalid={!validAddress}
                aria-describedby={!validAddress ? fieldId + '-address-hint' : undefined}
                placeholder="0.0.0.0:18080"
                onChange={(e) => setListen(e.target.value)}
                className="font-mono tabular-nums"
              />
            </FormField>
            <FormField
              label={t('set.entrance')}
              htmlFor={`${fieldId}-entrance`}
              hint={validPath ? t('set.entranceHint') : undefined}
              error={!validPath ? t('set.entranceHint') : undefined}
              errorId={fieldId + '-path-hint'}
            >
              <Input
                id={`${fieldId}-entrance`}
                value={entrance}
                aria-invalid={!validPath}
                aria-describedby={!validPath ? fieldId + '-path-hint' : undefined}
                onChange={(e) => setEntrance(e.target.value)}
                className="font-mono tabular-nums"
              />
            </FormField>
          </div>

          <div className="space-y-3 rounded-lg border border-border/80 bg-muted/25 p-3.5">
            <div className="flex items-center justify-between gap-4">
              <span className="text-sm font-medium">{t('set.bindDomain')}</span>
              <Switch
                aria-label={t('set.bindDomain')}
                checked={bindDomainEnabled}
                onCheckedChange={setBindDomainEnabled}
              />
            </div>

            {bindDomainEnabled && (
              <div className="space-y-1.5">
                <Input
                  value={bindDomain}
                  aria-label={t('set.bindDomain')}
                  aria-invalid={!validHost}
                  aria-describedby={!validHost ? fieldId + '-domain-hint' : undefined}
                  onChange={(e) => setBindDomain(e.target.value)}
                  placeholder="panel.example.com"
                />
                {!validHost && (
                  <p id={fieldId + '-domain-hint'} className="text-xs text-destructive">
                    {t('set.domainHint')}
                  </p>
                )}
              </div>
            )}
          </div>
          {moves && canSave && (
            <div className="space-y-1 rounded-md bg-muted p-3 text-sm">
              <p className="font-medium">{t('set.newAccess')}</p>
              <p className="select-all font-mono wrap-anywhere">{target.href}</p>
              <p className="text-xs text-subtle-foreground">{t('set.addressNow')}</p>
            </div>
          )}
          <PanelCertificate
            domain={saved.bind_domain_enabled ? saved.bind_domain : ''}
            disabled={saving || domainChanged || listenerChanged}
          />
        </fieldset>
      </CardContent>
    </Card>
  );
}
