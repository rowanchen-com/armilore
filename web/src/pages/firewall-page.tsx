import { usePanelTab } from '@/hooks/use-panel-cache-state';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { Plus, ShieldCheck } from '@phosphor-icons/react';
import { DialogPresence } from '@/components/ui/dialog';
import { RefreshButton } from '@/components/common/refresh-button';
import { Fail2banTab } from '@/components/firewall/fail2ban-tab';
import { ForwardsTab } from '@/components/firewall/forwarding-tab';
import { HostRules } from '@/components/firewall/host-rules';
import { IpRulesTab } from '@/components/firewall/ip-rules-tab';
import { PortRuleDialog } from '@/components/firewall/port-rule-dialog';
import { PortRules } from '@/components/firewall/port-rules';
import { DockerRules, TransferRules } from '@/components/firewall/docker-rules';
import { AsyncButton } from '@/components/common/async-button';
import { api } from '@/lib/api';
import { useFirewall } from '@/components/firewall/use-firewall';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useI18n } from '@/hooks/use-i18n';

type FirewallTab = 'ports' | 'forwards' | 'ip' | 'fail2ban' | 'docker';
const FIREWALL_TABS: FirewallTab[] = ['ports', 'forwards', 'ip', 'fail2ban', 'docker'];

export function FirewallPage() {
  const { t } = useI18n();
  const [params, setParams] = useSearchParams();
  const fwTab = usePanelTab('firewall', params.get('tab'), FIREWALL_TABS, 'ports');
  const [modal, setModal] = useState(false);

  function changeTab(nextTab: string) {
    const next = new URLSearchParams(params);
    next.set('tab', nextTab);
    setParams(next, { replace: true });
  }
  const {
    data,
    loading,
    writing,
    toggling,
    pending,
    seconds,
    pingEnabled,
    pingBusy,
    loadError,
    blocked,
    refresh,
    revision,
    change,
    handleToggle,
    decideSwitch,
    handlePing,
  } = useFirewall();
  const refreshing = loading || writing || pingBusy || toggling;
  const canEdit = !!data?.editable && !blocked;
  const enabled = pending?.enabled ?? data?.enabled;
  const unknown =
    !!pending?.retrying || (!pending && (!!loadError || !data || data.backend === 'unavailable'));
  const backendLabel =
    pending?.backend || (data?.backend === 'unavailable' ? t('fw.unsupported') : data?.backend);
  const tabProps = { backend: data?.backend ?? '', revision, change };
  const hint = !data
    ? null
    : data.backend === 'unavailable'
      ? 'fw.managerUnavailable'
      : data.backend === 'firewalld' && !enabled
        ? 'fw.startFirewalld'
        : data.backend === 'iptables'
          ? 'fw.iptablesHint'
          : data.backend === 'nft'
            ? 'fw.nftHint'
            : data.backend === 'ufw' && !enabled
              ? 'fw.stageHint'
              : 'fw.hint';
  return (
    <div className="space-y-grid">
      {loadError && (
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center gap-2">
            <span className="min-w-0 flex-1 break-words">{loadError}</span>
            <Button size="sm" variant="outline" disabled={refreshing} onClick={refresh}>
              {t('common.refresh')}
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {/* Control Header */}
      <Card>
        <CardHeader className="flex-wrap gap-3">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2.5">
              <CardTitle className="flex items-center gap-2">
                <ShieldCheck className="size-4.5 text-primary" />
                {t('nav.firewall')}
              </CardTitle>
              {!data && loading && !pending ? (
                <Spinner className="size-4" aria-label={t('common.loading')} />
              ) : (
                <Badge variant={unknown ? 'warning' : enabled ? 'success' : 'secondary'}>
                  {t(unknown ? 'fw.unverified' : enabled ? 'fw.active' : 'fw.inactive')}
                </Badge>
              )}
              {backendLabel && (
                <Badge variant="outline" className="font-mono text-xs">
                  {backendLabel}
                </Badge>
              )}
            </div>
            {data?.input_policy && (
              <p className="text-sm">
                {t('fw.inputPolicy')} · {data.input_policy}
              </p>
            )}
            {hint && <p className="text-xs text-muted-foreground">{t(hint)}</p>}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex h-control items-center gap-2 rounded-md border border-border bg-muted/35 px-3">
              <span className="text-sm font-medium text-foreground">
                {t(data?.backend === 'iptables' && !enabled ? 'fw.initialize' : 'fw.switchLabel')}
              </span>
              {toggling && <Spinner className="size-3.5 text-muted-foreground" />}
              <Switch
                aria-label={t('fw.switchLabel')}
                checked={!!enabled}
                disabled={!data?.toggleable || blocked || writing}
                onCheckedChange={(v) => void handleToggle(v)}
              />
            </div>
            {pingEnabled !== null && (
              <div className="flex h-control items-center gap-2 rounded-md border border-border bg-muted/35 px-3">
                <span className="text-sm font-medium text-foreground">{t('fwx.pingToggle')}</span>
                <Switch
                  aria-label={t('fwx.pingToggle')}
                  checked={pingEnabled}
                  disabled={blocked || writing}
                  onCheckedChange={handlePing}
                />
              </div>
            )}
            {data && ['ufw', 'firewalld'].includes(data.backend) && (
              <AsyncButton
                variant="outline"
                disabled={!enabled || blocked || writing}
                confirm={{ title: t('apps.reload') + ' · ' + data.backend }}
                onClick={() =>
                  change(async () => {
                    await api.post('/firewall/reload', {});
                  })
                }
              >
                {t('apps.reload')}
              </AsyncButton>
            )}
            <RefreshButton
              size="default"
              loading={loading}
              disabled={refreshing}
              onClick={refresh}
            />
            {fwTab === 'ports' && (
              <Button disabled={!canEdit} onClick={() => setModal(true)}>
                <Plus weight="bold" />
                {t('fw.addRule')}
              </Button>
            )}
          </div>
        </CardHeader>
        {pending && (
          <CardContent
            className="flex flex-wrap items-center gap-3 border-t border-warning/30 bg-warning/5 py-3.5"
            role="status"
          >
            <div className="min-w-48 flex-1 space-y-1 text-sm">
              <p className="font-medium tabular-nums">
                {pending.retrying
                  ? t('fw.restoreFailed', { backend: pending.backend })
                  : seconds > 0
                    ? t('fw.keepPrompt', {
                        backend: pending.backend,
                        seconds,
                        status: t(pending.enabled ? 'fw.active' : 'fw.inactive'),
                      })
                    : t('fw.expired')}
              </p>
              {seconds > 0 && <p className="text-xs text-muted-foreground">{t('fw.keepHint')}</p>}
            </div>
            <Button
              size="sm"
              variant="outline"
              disabled={toggling}
              onClick={() => void decideSwitch(false)}
            >
              {t('fw.revert')}
            </Button>
            <Button
              size="sm"
              disabled={toggling || pending.retrying || seconds === 0}
              onClick={() => void decideSwitch(true)}
            >
              {t('fw.keep')}
            </Button>
          </CardContent>
        )}
      </Card>

      {/* Firewall Section Tabs */}
      <Tabs value={fwTab} onValueChange={changeTab}>
        <TabsList>
          <TabsTrigger value="ports">{t('fwx.tabPorts')}</TabsTrigger>
          <TabsTrigger value="forwards">{t('fwx.tabForwards')}</TabsTrigger>
          <TabsTrigger value="ip">{t('fwx.tabIpRules')}</TabsTrigger>
          <TabsTrigger value="docker">Docker</TabsTrigger>
          <TabsTrigger value="fail2ban">{t('fwx.tabFail2ban')}</TabsTrigger>
        </TabsList>
      </Tabs>

      {fwTab === 'docker' ? (
        <DockerRules {...tabProps} disabled={blocked || writing} />
      ) : fwTab === 'forwards' ? (
        <>
          {data && !data.forwardable && (
            <Alert>
              <AlertDescription>{t('fw.forwardRequires')}</AlertDescription>
            </Alert>
          )}
          <ForwardsTab {...tabProps} disabled={blocked || !data?.forwardable} />
        </>
      ) : fwTab === 'ip' ? (
        <IpRulesTab {...tabProps} disabled={!canEdit} />
      ) : fwTab === 'fail2ban' ? (
        <Fail2banTab {...tabProps} disabled={blocked || !data} />
      ) : data ? (
        <>
          <TransferRules data={data} disabled={!canEdit || writing} change={change} />
          <PortRules data={data} disabled={blocked} change={change} onAdd={() => setModal(true)} />
          <HostRules data={data} />
        </>
      ) : loading ? (
        <div
          className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground"
          role="status"
        >
          <Spinner className="size-4" />
          {t('common.loading')}
        </div>
      ) : null}
      <DialogPresence>
        {modal && data && (
          <PortRuleDialog
            data={data}
            disabled={!canEdit}
            change={change}
            onClose={() => setModal(false)}
          />
        )}
      </DialogPresence>
    </div>
  );
}
