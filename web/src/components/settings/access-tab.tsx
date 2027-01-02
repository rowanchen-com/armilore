import { useEffect, useId, useState } from 'react';
import { FloppyDisk, ShieldCheck } from '@phosphor-icons/react';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/common/async-button';
import { CopyButton } from '@/components/common/copy-button';
import { FormField } from '@/components/common/form-section';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { NAV_GROUPS } from '@/config/navigation';
import { useAuth } from '@/hooks/use-auth';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import { getCachedResponse, invalidateQueryCache, setCachedResponse } from '@/lib/query-cache';
import { validDomain, validListener, validSystemIp } from '@/lib/network';
import { PanelCertificate } from './panel-certificate';
import { PolicyCard } from './panel-maintenance';
import { SessionsCard } from './sessions-card';
import { PasswordMfaCard } from './password-mfa-card';

const reservedPaths = new Set([
  '/api',
  '/assets',
  '/login',
  ...NAV_GROUPS.flatMap(({ items }) => items.map(({ path }) => path)),
]);

interface PanelAccessConfig {
  listen: string;
  system_ip: string;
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
      <PolicyCard />
      <SessionsCard />
    </div>
  );
}

function EntranceLink({ href }: { href: string }) {
  return (
    <div className="flex items-center gap-2">
      <a
        href={href}
        target="_blank"
        rel="noreferrer"
        className="select-all font-mono text-primary underline wrap-anywhere"
      >
        {href}
      </a>
      <CopyButton type="button" variant="ghost" size="icon-xs" text={href} />
    </div>
  );
}

function AccessForm({ initial }: { initial: AccessState }) {
  const { t } = useI18n();
  const { setSessionEntrance } = useAuth();
  const fieldId = useId();
  const [saved, setSaved] = useState<AccessState>(initial);
  const [listen, setListen] = useState(initial.listen);
  const [systemIp, setSystemIp] = useState(initial.system_ip ?? '');
  const [entrance, setEntrance] = useState(initial.entrance);
  const [tlsEnabled, setTlsEnabled] = useState(initial.tls_enabled);
  const [bindDomainEnabled, setBindDomainEnabled] = useState(initial.bind_domain_enabled);
  const [bindDomain, setBindDomain] = useState(initial.bind_domain);
  const [moved, setMoved] = useState<URL>();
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
  const reserved = pathChanged && !!slug && reservedPaths.has('/' + slug.toLowerCase());
  const validPath = !pathChanged || (!reserved && /^[a-zA-Z0-9_-]{6,64}$/.test(slug));
  const validHost = !bindDomainEnabled || validDomain(domain);
  const ipChanged = systemIp !== (saved.system_ip ?? '');
  const validIp = validSystemIp(systemIp);
  const changed = pathChanged || domainChanged || listenerChanged || ipChanged;
  const canSave = changed && validAddress && validPath && validHost && validIp;
  const target = new URL(window.location.origin);
  if (bindDomainEnabled && validHost) target.hostname = domain;
  if (validPath) target.pathname = '/' + slug;
  const crossHost = target.origin !== window.location.origin;
  const moves = pathChanged || (domainChanged && crossHost);
  const moveNotice = t(pathChanged ? 'set.entranceChange' : 'set.addressNow');

  const confirm =
    moves || listenerChanged
      ? {
          title: t('set.access'),
          description: [
            moves && moveNotice,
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
    if (ipChanged) patch.system_ip = systemIp;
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
      const next = { ...config, restart_required };
      setCachedResponse('/panel/access', next);
      setSaved(next);
      setListen(config.listen);
      setSystemIp(config.system_ip);
      setEntrance(config.entrance);
      setTlsEnabled(config.tls_enabled);
      setBindDomainEnabled(config.bind_domain_enabled);
      setBindDomain(config.bind_domain);
      if (pathChanged) {
        // External clients still need the entrance in their metrics and MCP URLs.
        setSessionEntrance(config.entrance);
        invalidateQueryCache(['/mcp']);
      }
      if (moves) setMoved(target);
      if (moves && crossHost) return;
      toast.success(t(restart_required ? 'set.savedRestart' : 'set.accessSaved'));
    } finally {
      setSaving(false);
    }
  }

  if (moved && moved.origin !== window.location.origin) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>{t('set.newAccess')}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <EntranceLink href={moved.href} />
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
              error={
                !validPath ? t(reserved ? 'set.entranceReserved' : 'set.entranceHint') : undefined
              }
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

          <FormField
            label={t('set.systemIp')}
            htmlFor={fieldId + '-system-ip'}
            hint={validIp ? t('set.systemIpHint') : undefined}
            error={!validIp ? t('set.systemIpInvalid') : undefined}
            errorId={fieldId + '-system-ip-error'}
          >
            <Input
              id={fieldId + '-system-ip'}
              aria-invalid={!validIp}
              aria-describedby={validIp ? undefined : fieldId + '-system-ip-error'}
              value={systemIp}
              onChange={(e) => setSystemIp(e.target.value)}
              className="font-mono tabular-nums"
            />
          </FormField>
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
                  id={`${fieldId}-bind-domain`}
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
          {moves && canSave ? (
            <div className="space-y-1 rounded-md bg-muted p-3 text-sm">
              <p className="font-medium">{t('set.newAccess')}</p>
              <p className="select-all font-mono wrap-anywhere">{target.href}</p>
              <p className="text-xs text-subtle-foreground">{moveNotice}</p>
            </div>
          ) : moved && !moves ? (
            <div className="space-y-1 rounded-md bg-muted p-3 text-sm" role="status">
              <p className="font-medium">{t('set.newAccess')}</p>
              <EntranceLink href={moved.href} />
            </div>
          ) : null}
          <PanelCertificate
            domain={saved.bind_domain_enabled ? saved.bind_domain : ''}
            disabled={saving || domainChanged || listenerChanged || ipChanged}
          />
        </fieldset>
      </CardContent>
    </Card>
  );
}
