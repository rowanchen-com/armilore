import { useState } from 'react';
import { ShieldWarning } from '@phosphor-icons/react';
import { toast } from 'sonner';
import { AsyncButton } from '@/components/common/async-button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { useI18n } from '@/hooks/use-i18n';
import { api } from '@/lib/api';
import { useFirewallTab, type FirewallTabProps } from './use-firewall-tab';
import { useRuleList } from './use-rule-list';
import { HostConfigEditor } from '@/components/common/host-config-editor';

interface Fail2banView {
  settings?: Record<string, string>;
  revision?: string;
  installed: boolean;
  running: boolean;
  jails: string[];
  jail: string | null;
  jail_error: string | null;
  banned: string[];
  maxretry: number;
  bantime: number;
  findtime: number;
}

const thresholds = [
  { key: 'maxretry', label: 'fwx.f2bMaxRetry', min: 2, max: 50 },
  { key: 'findtime', label: 'fwx.f2bFindTime', min: 60, max: 86400 },
  { key: 'bantime', label: 'fwx.f2bBanTime', min: 60, max: 2592000 },
] as const;

type Threshold = (typeof thresholds)[number]['key'];

export function Fail2banTab({ disabled, revision, change }: FirewallTabProps) {
  const { t } = useI18n();
  const [selected, setSelected] = useState('');
  const [banIp, setBanIp] = useState('');
  const [settings, setSettings] = useState<Record<string, string>>({});
  const [draft, setDraft] = useState<Partial<Record<Threshold, string>>>({});
  const path = '/security/fail2ban' + (selected ? '?jail=' + encodeURIComponent(selected) : '');
  const { data: f2b, loading, loadError, refresh } = useFirewallTab<Fail2banView>(path, revision);
  const list = useRuleList('firewall.fail2ban', f2b?.banned ?? [], (ip) => ip, 'fw.searchAddress');
  const locked = disabled || loading || !!loadError || !f2b?.installed;
  const value = (key: Threshold) => draft[key] ?? String(f2b?.[key] ?? '');
  const valid = ({ key, min, max }: (typeof thresholds)[number]) =>
    /^\d+$/.test(value(key)) && Number(value(key)) >= min && Number(value(key)) <= max;
  const changed =
    Object.keys(settings).length > 0 ||
    thresholds.some(({ key }) => Number(value(key)) !== f2b?.[key]);
  const jail = f2b?.jail;

  function operate(payload: Record<string, unknown>) {
    return change(async () => {
      await api.post('/security/fail2ban', payload);
      if (payload.action === 'ban') setBanIp('');
      if (payload.action === 'save_jail') {
        setDraft({});
        setSettings({});
      }
      toast.success(t('common.actionCompleted'));
    });
  }

  return (
    <Card>
      <CardHeader className="flex-wrap gap-2">
        <CardTitle className="flex-wrap text-sm">
          <ShieldWarning className="size-4 text-primary" />
          {t('fwx.f2bStatus')}
          {f2b && !loadError && (
            <Badge variant={f2b.running ? 'success' : 'secondary'}>
              {t(!f2b.installed ? 'fw.notInstalled' : f2b.running ? 'fw.active' : 'fw.inactive')}
            </Badge>
          )}
        </CardTitle>
        {f2b?.installed && (
          <div className="flex flex-wrap items-center gap-2">
            {f2b.running ? (
              <>
                <AsyncButton
                  size="sm"
                  variant="outline"
                  disabled={locked}
                  onClick={() => operate({ action: 'restart' })}
                >
                  {t('sysx.restart')}
                </AsyncButton>
                <AsyncButton
                  size="sm"
                  variant="outline"
                  disabled={locked}
                  confirm={{
                    title: t('fw.stopFail2ban'),
                    destructive: true,
                    confirmText: t('sysx.stop'),
                  }}
                  onClick={() => operate({ action: 'stop' })}
                >
                  {t('sysx.stop')}
                </AsyncButton>
              </>
            ) : (
              <AsyncButton
                size="sm"
                variant="outline"
                disabled={locked}
                onClick={() => operate({ action: 'start' })}
              >
                {t('sysx.start')}
              </AsyncButton>
            )}
          </div>
        )}
      </CardHeader>
      <CardContent className="space-y-4">
        {loadError ? (
          <Alert variant="destructive">
            <AlertDescription className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 flex-1 break-words">{loadError}</span>
              <Button size="sm" variant="outline" disabled={loading} onClick={refresh}>
                {t('common.refresh')}
              </Button>
            </AlertDescription>
          </Alert>
        ) : !f2b ? (
          <p role="status">{t('common.loading')}</p>
        ) : !f2b.installed ? (
          <p className="text-sm text-muted-foreground">
            {t('fw.installFail2ban')} <code>apt install fail2ban</code> ·{' '}
            <code>dnf install fail2ban</code>
          </p>
        ) : (
          <>
            <fieldset className="space-y-3 rounded-md border bg-muted/20 p-3">
              <legend className="px-1 text-sm font-semibold">{t('fw.sshJail')}</legend>
              <HostConfigEditor kind="jail" disabled={locked} updated={refresh} />
              <div className="grid gap-3 sm:grid-cols-2">
                {['port', 'logpath', 'banaction', 'mode', 'ignoreip'].map((key) => {
                  const options =
                    key === 'mode'
                      ? ['normal', 'extra', 'ddos', 'aggressive']
                      : key === 'banaction'
                        ? [
                            'iptables-multiport',
                            'nftables-multiport',
                            'nftables',
                            'firewallcmd-multiport',
                            'ufw',
                          ]
                        : undefined;
                  const current = settings[key] ?? f2b.settings?.[key] ?? '';
                  const update = (v: string) => setSettings({ ...settings, [key]: v });
                  return (
                    <label className="space-y-1.5 text-sm" key={key}>
                      {key === 'ignoreip'
                        ? t('fw.whitelist')
                        : key === 'port'
                          ? t('sysx.sshPort')
                          : key}
                      {options ? (
                        <NativeSelect
                          value={current}
                          disabled={locked}
                          onChange={(e) => update(e.target.value)}
                        >
                          <NativeSelectOption value="">—</NativeSelectOption>
                          {options.map((v) => (
                            <NativeSelectOption key={v} value={v}>
                              {v}
                            </NativeSelectOption>
                          ))}
                        </NativeSelect>
                      ) : (
                        <Input
                          disabled={locked}
                          value={current}
                          placeholder={
                            key === 'port'
                              ? '22'
                              : key === 'ignoreip'
                                ? '127.0.0.1/8 ::1'
                                : '/var/log/auth.log'
                          }
                          onChange={(e) => update(e.target.value)}
                        />
                      )}
                    </label>
                  );
                })}
              </div>
              <div className="grid gap-3 sm:grid-cols-3">
                {thresholds.map((field) => (
                  <div className="space-y-1.5" key={field.key}>
                    <Label htmlFor={'f2b-' + field.key}>{t(field.label)}</Label>
                    <Input
                      id={'f2b-' + field.key}
                      type="number"
                      min={field.min}
                      max={field.max}
                      className="font-mono"
                      value={value(field.key)}
                      aria-invalid={!valid(field)}
                      aria-describedby={'f2b-range-' + field.key}
                      disabled={locked}
                      onChange={(event) => setDraft({ ...draft, [field.key]: event.target.value })}
                    />
                    <p
                      id={'f2b-range-' + field.key}
                      className={
                        valid(field) ? 'text-xs text-muted-foreground' : 'text-xs text-destructive'
                      }
                    >
                      {field.min} – {field.max}
                    </p>
                  </div>
                ))}
              </div>
              <div className="flex flex-wrap items-center justify-end gap-2">
                <span className="mr-auto text-xs text-muted-foreground">{t('fw.sshSaveHint')}</span>
                {(Object.keys(draft).length > 0 || Object.keys(settings).length > 0) && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setDraft({});
                      setSettings({});
                    }}
                    disabled={locked}
                  >
                    {t('common.cancel')}
                  </Button>
                )}
                <AsyncButton
                  size="sm"
                  disabled={
                    locked || !thresholds.every(valid) || (!changed && f2b.jails.includes('sshd'))
                  }
                  onClick={() =>
                    operate({
                      action: 'save_jail',
                      settings: { ...f2b.settings, ...settings },
                      revision: f2b.revision,
                      jail: 'sshd',
                      maxretry: Number(value('maxretry')),
                      findtime: Number(value('findtime')),
                      bantime: Number(value('bantime')),
                    })
                  }
                >
                  {t('common.save')}
                </AsyncButton>
              </div>
            </fieldset>
            {f2b.running && (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center gap-2">
                  <Label htmlFor="fail2ban-jail">{t('fw.jail')}</Label>
                  {f2b.jails.length > 0 && (
                    <NativeSelect
                      id="fail2ban-jail"
                      wrapperClassName="w-full sm:w-48"
                      value={jail ?? ''}
                      disabled={loading}
                      onChange={(e) => {
                        setSelected(e.target.value);
                        setBanIp('');
                      }}
                    >
                      {!jail && (
                        <NativeSelectOption value="" disabled>
                          {t('fw.chooseJail')}
                        </NativeSelectOption>
                      )}
                      {f2b.jails.map((name) => (
                        <NativeSelectOption key={name} value={name}>
                          {name}
                        </NativeSelectOption>
                      ))}
                    </NativeSelect>
                  )}
                  {jail && !f2b.jail_error && (
                    <>
                      <Input
                        className="sm:max-w-xs"
                        value={banIp}
                        aria-label={t('fwx.f2bBanIp')}
                        placeholder={t('fwx.f2bBanIp')}
                        onChange={(e) => setBanIp(e.target.value)}
                        disabled={locked}
                      />
                      <AsyncButton
                        size="sm"
                        variant="outline"
                        disabled={locked || !banIp.trim()}
                        confirm={{
                          title: t('fwx.f2bBanIp'),
                          description: jail + ' · ' + banIp.trim(),
                          destructive: true,
                        }}
                        onClick={() => operate({ action: 'ban', jail, ip: banIp.trim() })}
                      >
                        {t('fwx.f2bBanIp')}
                      </AsyncButton>
                    </>
                  )}
                </div>
                {f2b.jail_error ? (
                  <Alert variant="destructive">
                    <AlertDescription>{f2b.jail_error}</AlertDescription>
                  </Alert>
                ) : !jail ? (
                  <p className="text-sm text-muted-foreground">
                    {t(f2b.jails.length ? 'fw.chooseJail' : 'fw.noJails')}
                  </p>
                ) : (
                  <>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                      <span>
                        {t('fwx.f2bBanned')} ({list.total})
                      </span>
                      {list.search}
                    </div>
                    {list.rows.length ? (
                      <div className="flex flex-wrap gap-2">
                        {list.rows.map((ip) => (
                          <div
                            key={ip}
                            className="inline-flex max-w-full items-center gap-2 rounded-md border px-2.5 py-1 font-mono text-xs"
                          >
                            <span className="break-all">{ip}</span>
                            <AsyncButton
                              size="xs"
                              variant="ghost"
                              disabled={locked}
                              confirm={{ title: t('fwx.f2bUnban'), description: jail + ' · ' + ip }}
                              onClick={() => operate({ action: 'unban', jail, ip })}
                            >
                              {t('fwx.f2bUnban')}
                            </AsyncButton>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="text-sm text-muted-foreground">
                        {t(f2b.banned.length ? 'fw.noMatch' : 'common.empty')}
                      </p>
                    )}
                    {list.pager}
                  </>
                )}
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
