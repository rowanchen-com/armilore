import { useState, type FormEvent } from 'react';
import { Plus } from '@phosphor-icons/react';

import { CopyButton } from '@/components/common/copy-button';
import { OneTimeSecret } from '@/components/common/one-time-secret';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { useConfirm } from '@/hooks/use-confirm';
import { useAuth } from '@/hooks/use-auth';
import { useI18n } from '@/hooks/use-i18n';
import { api, ApiRequestError, errorMessage } from '@/lib/api';
import { TOKEN_SCOPES, tokenSources, type ApiToken, type TokenScope } from '@/lib/auth/tokens';
import { browserZone, localDateTime } from '@/lib/format';

function MetricsEndpoint() {
  const { t } = useI18n();
  const { session } = useAuth();
  if (!session) return null;
  const url = `${window.location.origin}/${session.entrance}/api/v1/metrics`;
  return (
    <div className="space-y-1.5 rounded-md border bg-muted/40 px-3 py-2">
      <p className="text-xs leading-relaxed text-subtle-foreground">{t('set.metricsHint')}</p>
      <div className="flex items-center gap-2">
        <code className="flex-1 break-all text-xs select-all">{url}</code>
        <CopyButton variant="outline" size="icon-sm" text={url} type="button" />
      </div>
    </div>
  );
}

export function TokenDialog({
  token,
  onClose,
  onChange,
}: {
  token: ApiToken | null;
  onClose: () => void;
  onChange: () => void;
}) {
  const { t } = useI18n();
  const { session } = useAuth();
  const [name, setName] = useState(token?.name ?? '');
  const [scope, setScope] = useState<TokenScope>(token?.scope ?? 'read');
  const confirm = useConfirm();
  const [rotate, setRotate] = useState(false);
  const [enabled, setEnabled] = useState(token?.enabled ?? true);
  const [permanent, setPermanent] = useState(token?.expires_at === 0);
  const [expiry, setExpiry] = useState(() =>
    localDateTime(token?.expires_at || Math.floor(Date.now() / 1000) + 90 * 86400),
  );
  const [sources, setSources] = useState(token?.allowed_ips.join('\n') ?? '');
  const [secret, setSecret] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [stale, setStale] = useState(false);
  const ips = tokenSources(sources);
  const currentIp = session?.client_ip;

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || stale || secret || !name.trim()) return;
    const expires = permanent ? 0 : Math.floor(Date.parse(expiry) / 1000);
    if (!permanent && (!Number.isFinite(expires) || expires <= 0)) {
      setError(t('set.tokenInvalidExpiry'));
      return;
    }
    if (sources.trim() && !ips.length) {
      setError(t('set.tokenInvalidIps'));
      return;
    }
    setSaving(true);
    setError('');
    try {
      const body = { name: name.trim(), expires_at: expires, allowed_ips: ips };
      if (token) {
        if (
          rotate &&
          !(await confirm({
            title: t('set.rotateToken'),
            description: t('set.tokenDeleteDesc'),
            destructive: true,
          }))
        )
          return;
        const result = await api.put<{ token?: string }>(`/tokens/${token.id}`, {
          ...body,
          revision: token.revision,
          enabled,
          rotate,
        });
        if (result.token) setSecret(result.token);
        else onClose();
      } else {
        const result = await api.post<{ token: string }>('/tokens', { ...body, scope });
        setSecret(result.token);
      }
      onChange();
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 409) {
        setStale(true);
        onChange();
      }
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving && !secret) onClose();
      }}
    >
      <DialogContent
        showCloseButton={!saving && !secret}
        allowOutsideInteraction={!saving && !secret}
        onInteractOutside={(event) => {
          if (secret || saving) event.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle>{t(token ? 'set.editToken' : 'set.issueTokenTitle')}</DialogTitle>
          <DialogDescription>
            {secret
              ? t('set.tokenOnce')
              : token
                ? `#${token.id} · ${t(TOKEN_SCOPES[scope])}`
                : t('set.tokenScopeHint')}
          </DialogDescription>
        </DialogHeader>
        {secret ? (
          <div className="space-y-4">
            <OneTimeSecret value={secret} />
            {scope === 'metrics' && <MetricsEndpoint />}
            <DialogFooter>
              <Button type="button" onClick={onClose}>
                {t('common.close')}
              </Button>
            </DialogFooter>
          </div>
        ) : (
          <form onSubmit={(event) => void save(event)}>
            <fieldset className="min-w-0 space-y-4" disabled={saving || stale}>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="token-name">{t('set.tokenName')}</Label>
                  <Input
                    autoFocus
                    required
                    id="token-name"
                    value={name}
                    autoComplete="off"
                    onChange={(e) => setName(e.target.value)}
                  />
                </div>
                {token ? (
                  <div className="flex items-center gap-2 sm:mt-6">
                    <Switch id="token-enabled" checked={enabled} onCheckedChange={setEnabled} />
                    <Label htmlFor="token-enabled">
                      {t(enabled ? 'common.enabled' : 'common.disabled')}
                    </Label>
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    <Label htmlFor="token-scope">{t('set.tokenScope')}</Label>
                    <NativeSelect
                      id="token-scope"
                      value={scope}
                      onChange={(e) => setScope(e.target.value as TokenScope)}
                    >
                      {Object.entries(TOKEN_SCOPES).map(([key, label]) => (
                        <NativeSelectOption key={key} value={key}>
                          {t(label)}
                        </NativeSelectOption>
                      ))}
                    </NativeSelect>
                  </div>
                )}
              </div>
              {scope === 'metrics' && <MetricsEndpoint />}
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Label htmlFor={permanent ? 'token-permanent' : 'token-expiry'}>
                    {t('common.expiresAt')}
                  </Label>
                  <div className="flex items-center gap-2">
                    <Switch
                      id="token-permanent"
                      size="sm"
                      checked={permanent}
                      onCheckedChange={setPermanent}
                    />
                    <Label className="text-xs" htmlFor="token-permanent">
                      {t('set.noExpiry')}
                    </Label>
                  </div>
                </div>
                {!permanent && (
                  <div className="flex flex-wrap items-center gap-2">
                    <Input
                      className="min-w-0 flex-1"
                      id="token-expiry"
                      required
                      type="datetime-local"
                      step={1}
                      value={expiry}
                      onChange={(e) => setExpiry(e.target.value)}
                    />
                    <span className="text-xs text-muted-foreground">{browserZone()}</span>
                  </div>
                )}
              </div>
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Label htmlFor="token-ips">{t('set.tokenIps')}</Label>
                  {currentIp && !ips.includes(currentIp) && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      className="max-w-full"
                      title={currentIp}
                      onClick={() => setSources([...ips, currentIp].join('\n'))}
                    >
                      <Plus />
                      <span className="truncate">{t('set.addIp', { ip: currentIp })}</span>
                    </Button>
                  )}
                </div>
                <Textarea
                  className="min-h-16 font-mono text-xs"
                  id="token-ips"
                  value={sources}
                  rows={2}
                  spellCheck={false}
                  aria-describedby="token-ips-hint"
                  placeholder={'192.0.2.8\n2001:db8::/64'}
                  onChange={(e) => setSources(e.target.value)}
                />
                <p id="token-ips-hint" className="text-xs leading-relaxed text-muted-foreground">
                  {t('set.tokenIpsHint')}
                </p>
              </div>
              {token && (
                <label className="flex items-center gap-2 text-sm">
                  <Switch checked={rotate} onCheckedChange={setRotate} />
                  {t('set.rotateToken')}
                </label>
              )}
            </fieldset>
            {error && (
              <Alert variant="destructive" className="mt-3">
                <AlertDescription role="alert">{error}</AlertDescription>
              </Alert>
            )}
            <DialogFooter>
              <Button type="button" variant="outline" disabled={saving} onClick={onClose}>
                {t('common.cancel')}
              </Button>
              <Button type="submit" disabled={saving || stale || !name.trim()} aria-busy={saving}>
                {saving && <Spinner />}
                {t(token ? 'common.save' : 'common.create')}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
