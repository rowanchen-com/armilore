import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowsClockwise,
  Plus,
  ShieldCheck,
  TerminalWindow,
  Trash as Trash2,
} from '@phosphor-icons/react';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/async-button';
import { Fail2banTab, ForwardsTab, IpRulesTab } from '@/components/firewall/firewall-advanced-tabs';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useConfirm } from '@/hooks/use-confirm';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import { formatTimestamp } from '@/lib/format';
import { cn } from '@/lib/utils';

interface ManagedFirewallRule {
  backend: string;
  verified: boolean;
  restorable: boolean;
  forgettable: boolean;
  id: number;
  port: string;
  protocol: 'tcp' | 'udp' | 'any';
  action: 'allow' | 'deny';
  source: string;
  comment: string;
  created_at: number;
}

interface HostRule {
  port: string;
  action: string;
  source: string;
  comment: string;
}

interface PendingSwitch {
  id: string;
  backend: string;
  enabled: boolean;
  remaining: number;
  retrying: boolean;
}

interface FirewallData {
  reports: { tool: string; error: boolean; text: string; truncated?: boolean }[];
  backend: string;
  enabled: boolean;
  editable?: boolean;
  simulated?: boolean;
  toggleable?: boolean;
  can_forget?: boolean;
  managed_rules: ManagedFirewallRule[];
  rules: HostRule[];
}

const PORT_PRESETS = [
  { port: '22', protocol: 'tcp' as const, comment: 'SSH' },
  { port: '80', protocol: 'tcp' as const, comment: 'HTTP' },
  { port: '443', protocol: 'tcp' as const, comment: 'HTTPS' },
  { port: '3306', protocol: 'tcp' as const, comment: 'MySQL / MariaDB' },
  { port: '5432', protocol: 'tcp' as const, comment: 'PostgreSQL' },
  { port: '6379', protocol: 'tcp' as const, comment: 'Redis' },
];

export function FirewallPage() {
  const { t } = useI18n();
  const confirm = useConfirm();
  const [fwTab, setFwTab] = useState<'ports' | 'forwards' | 'ip' | 'fail2ban'>('ports');
  const [pingEnabled, setPingEnabled] = useState<boolean | null>(null);
  const [pingEditable, setPingEditable] = useState(false);
  const [pingBusy, setPingBusy] = useState(false);
  const [data, setData] = useState<FirewallData | null>(null);
  const [loading, setLoading] = useState(true);
  const [toggling, setToggling] = useState(false);
  const [pending, setPending] = useState<PendingSwitch | null>(null);
  const [seconds, setSeconds] = useState(0);
  const requestId = useRef(0);
  const switchId = useRef(0);

  const [modal, setModal] = useState(false);
  const [port, setPort] = useState('');
  const [protocol, setProtocol] = useState<'tcp' | 'udp' | 'any'>('tcp');
  const [action, setAction] = useState<'allow' | 'deny'>('allow');
  const [source, setSource] = useState('0.0.0.0/0');
  const [comment, setComment] = useState('');

  const load = useCallback(async () => {
    const id = ++requestId.current;
    try {
      const next = await api.get<FirewallData>('/firewall');
      if (id === requestId.current) setData(next);
    } catch (e) {
      if (id === requestId.current) toast.error(errorMessage(e));
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  }, []);

  const updateSwitch = useCallback((next: PendingSwitch | null) => {
    setPending(next);
    setSeconds(next?.remaining ?? 0);
  }, []);

  const readSwitch = useCallback(
    async (poll = false) => {
      const id = ++switchId.current;
      try {
        const res = await api.get<{ pending: PendingSwitch | null }>('/firewall/pending', true);
        if (id !== switchId.current) return;
        updateSwitch(res.pending);
        if (poll && !res.pending) {
          setLoading(true);
          void load();
        }
      } catch (e) {
        if (!poll && id === switchId.current) toast.error(errorMessage(e));
      }
    },
    [load, updateSwitch],
  );

  useEffect(() => {
    let mounted = true;
    queueMicrotask(() => {
      if (mounted) {
        void readSwitch();
        void load();
        void api
          .get<{ ping_enabled: boolean | null; available?: boolean; editable?: boolean }>(
            '/firewall/ping',
            true,
          )
          .then((res) => {
            if (mounted) {
              setPingEnabled(res.ping_enabled);
              setPingEditable(Boolean(res.editable ?? res.available));
            }
          })
          .catch(() => {});
      }
    });
    return () => {
      mounted = false;
    };
  }, [load, readSwitch]);

  function refresh() {
    setLoading(true);
    void readSwitch();
    void load();
  }

  useEffect(() => {
    if (!pending || toggling) return;
    const until = Date.now() + pending.remaining * 1000;
    const countdown = window.setInterval(() => {
      setSeconds(Math.max(0, Math.ceil((until - Date.now()) / 1000)));
    }, 1000);
    let polling = false;
    const poll = window.setInterval(
      () => {
        if (polling) return;
        polling = true;
        void readSwitch(true).finally(() => {
          polling = false;
        });
      },
      pending.remaining > 0 ? 5000 : 3000,
    );
    return () => {
      window.clearInterval(countdown);
      window.clearInterval(poll);
    };
  }, [pending, readSwitch, toggling]);

  async function handleToggle(enabled: boolean) {
    if (pending || toggling || !data?.toggleable) return;
    if (
      !(await confirm({
        title: t('fw.toggleTitle', { backend: data.backend }),
        description:
          data.backend === 'iptables'
            ? t(enabled ? 'fw.policyEnable' : 'fw.policyDisable')
            : t('fw.toggleWarning'),
        destructive: true,
      }))
    )
      return;
    setToggling(true);
    try {
      switchId.current++;
      const res = await api.post<{ pending: PendingSwitch }>('/firewall/toggle', {
        enabled,
        backend: data.backend,
      });
      updateSwitch(res.pending);
    } catch (e) {
      toast.error(errorMessage(e));
      refresh();
    } finally {
      setToggling(false);
    }
  }

  async function decideSwitch(keep: boolean) {
    if (!pending || toggling) return;
    setToggling(true);
    switchId.current++;
    try {
      await api.post('/firewall/pending', { id: pending.id, keep });
      updateSwitch(null);
      toast.success(
        keep ? t(pending.enabled ? 'fw.enabledToast' : 'fw.disabledToast') : t('fw.reverted'),
      );
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      refresh();
      setToggling(false);
    }
  }

  function resetForm() {
    setPort('');
    setProtocol('tcp');
    setAction('allow');
    setSource('0.0.0.0/0');
    setComment('');
  }

  async function handleCreateRule() {
    if (!port.trim()) {
      toast.error(t('fw.portRequired'));
      return;
    }
    try {
      await api.post('/firewall/rules', {
        port: port.trim(),
        protocol,
        action,
        source: source.trim() || '0.0.0.0/0',
        comment: comment.trim(),
      });
      toast.success(t('fw.ruleCreated'));
      setModal(false);
      resetForm();
      await load();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  async function handleDeleteRule(rule: ManagedFirewallRule) {
    try {
      await api.delete(`/firewall/rules/${rule.id}${rule.verified ? '' : '/record'}`);
      toast.success(t(rule.verified ? 'fw.ruleDeleted' : 'fw.forgot'));
      await load();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  const managedRules = data?.managed_rules || [];
  const hostRules = data?.rules || [];
  const reports = data?.reports || [];
  const busy = loading || toggling || !!pending;
  const canEdit = Boolean(data?.editable) && !busy;
  const enabled = pending?.enabled ?? data?.enabled;

  const backendLabel = !data
    ? t('common.loading')
    : data.simulated
      ? t('fw.simulatedBackend')
      : data.backend === 'unavailable'
        ? t('fw.unsupported')
        : data.backend || t('fw.inactive');

  return (
    <div className="space-y-grid">
      {/* Control Header */}
      <Card>
        <CardHeader className="flex-wrap gap-3">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2.5">
              <CardTitle className="flex items-center gap-2">
                <ShieldCheck className="size-4.5 text-primary" />
                {t('nav.firewall')}
              </CardTitle>
              <Badge
                variant={pending?.retrying ? 'warning' : enabled ? 'success' : 'secondary'}
                dot
              >
                {pending?.retrying
                  ? t('fw.unverified')
                  : enabled
                    ? t('fw.active')
                    : t('fw.inactive')}
              </Badge>
              <Badge variant="outline" className="font-mono text-[11px]">
                {backendLabel}
              </Badge>
            </div>
            <p className="text-xs text-muted-foreground">
              {t(
                data?.backend === 'unavailable'
                  ? 'fw.linuxOnlyHint'
                  : data?.backend === 'iptables'
                    ? 'fw.iptablesHint'
                    : data?.backend === 'nft'
                      ? 'fw.nftHint'
                      : data?.backend === 'ufw' && !enabled
                        ? 'fw.stageHint'
                        : 'fw.hint',
              )}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="flex items-center gap-2 rounded-md border border-border bg-muted/35 px-3 py-1.5">
              <span className="text-sm font-medium text-foreground">
                {t(data?.backend === 'iptables' && !enabled ? 'fw.initialize' : 'fw.switchLabel')}
              </span>
              {toggling && <Spinner className="size-3.5 text-muted-foreground" />}
              <Switch
                aria-label={t('fw.switchLabel')}
                checked={!!enabled}
                disabled={!data?.toggleable || busy}
                onCheckedChange={(v) => void handleToggle(v)}
              />
            </div>
            {pingEnabled !== null && (
              <div className="flex items-center gap-2 rounded-md border border-border bg-muted/35 px-3 py-1.5">
                <span className="text-xs font-medium text-foreground">{t('fwx.pingToggle')}</span>
                <Switch
                  checked={pingEnabled}
                  disabled={!pingEditable || busy || pingBusy}
                  onCheckedChange={async (v) => {
                    setPingBusy(true);
                    try {
                      const saved = await api.post<{ ping_enabled: boolean }>('/firewall/ping', {
                        enabled: v,
                      });
                      setPingEnabled(saved.ping_enabled);
                      toast.success(t(saved.ping_enabled ? 'fwx.pingAllowed' : 'fwx.pingBlocked'));
                    } catch (e) {
                      toast.error(errorMessage(e));
                    } finally {
                      setPingBusy(false);
                    }
                  }}
                />
              </div>
            )}
            <Button variant="outline" size="sm" disabled={loading || toggling} onClick={refresh}>
              <ArrowsClockwise
                weight="regular"
                className={cn('size-3.5', loading && 'animate-spin')}
              />
              {t('common.refresh')}
            </Button>
            <Button
              size="sm"
              disabled={!canEdit}
              onClick={() => {
                resetForm();
                setModal(true);
              }}
            >
              <Plus weight="bold" />
              {t('fw.addRule')}
            </Button>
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
      <Tabs
        value={fwTab}
        onValueChange={(v) => setFwTab(v as 'ports' | 'forwards' | 'ip' | 'fail2ban')}
      >
        <TabsList className="flex-wrap">
          <TabsTrigger value="ports">{t('fwx.tabPorts')}</TabsTrigger>
          <TabsTrigger value="forwards">{t('fwx.tabForwards')}</TabsTrigger>
          <TabsTrigger value="ip">{t('fwx.tabIpRules')}</TabsTrigger>
          <TabsTrigger value="fail2ban">{t('fwx.tabFail2ban')}</TabsTrigger>
        </TabsList>
      </Tabs>

      {fwTab === 'forwards' ? (
        <ForwardsTab />
      ) : fwTab === 'ip' ? (
        <IpRulesTab />
      ) : fwTab === 'fail2ban' ? (
        <Fail2banTab />
      ) : (
        <>
          {/* Panel Managed Rules */}
          <Card>
            <CardHeader>
              <CardTitle className="text-sm">{t('fw.managedRules')}</CardTitle>
              <span className="font-mono text-xs text-muted-foreground tabular-nums">
                {managedRules.length}
              </span>
            </CardHeader>
            <CardContent className="p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('fw.portProtocol')}</TableHead>
                    <TableHead>{t('fw.policy')}</TableHead>
                    <TableHead>{t('fw.source')}</TableHead>
                    <TableHead>{t('fw.comment')}</TableHead>
                    <TableHead>{t('logs.time')}</TableHead>
                    <TableHead className="text-right">{t('common.actions')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {managedRules.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={6} className="py-10 text-center text-muted-foreground">
                        <div className="space-y-2">
                          <p>{t(canEdit ? 'fw.emptyManaged' : 'fw.emptyReadOnly')}</p>
                          {canEdit && (
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => {
                                resetForm();
                                setModal(true);
                              }}
                            >
                              <Plus weight="bold" />
                              {t('fw.addRule')}
                            </Button>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  ) : (
                    managedRules.map((r) => (
                      <TableRow key={r.id}>
                        <TableCell className="font-mono font-medium tabular-nums">
                          {r.port}
                          <span className="ml-1.5 text-xs text-muted-foreground uppercase">
                            /{r.protocol}
                          </span>
                        </TableCell>
                        <TableCell>
                          <Badge variant={r.action === 'allow' ? 'success' : 'destructive'} dot>
                            {r.action === 'allow' ? t('fw.allow') : t('fw.deny')}
                          </Badge>
                        </TableCell>
                        <TableCell className="font-mono text-xs tabular-nums">
                          {r.source === '0.0.0.0/0' ? t('fw.anySource') : r.source}
                        </TableCell>
                        <TableCell className="text-muted-foreground">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span>{r.comment || '—'}</span>
                            {r.backend && (
                              <Badge variant="outline" className="font-mono text-[11px]">
                                {r.backend}
                              </Badge>
                            )}
                            {!r.verified && <Badge variant="warning">{t('fw.unverified')}</Badge>}
                          </div>
                        </TableCell>
                        <TableCell className="font-mono text-xs text-muted-foreground tabular-nums">
                          {formatTimestamp(r.created_at)}
                        </TableCell>
                        <TableCell className="text-right">
                          <div className="inline-flex items-center justify-end gap-1.5">
                            {r.restorable && (
                              <AsyncButton
                                variant="outline"
                                size="sm"
                                disabled={!canEdit}
                                confirm={{
                                  title: t('fw.restoreTitle', { port: r.port + '/' + r.protocol }),
                                  description: t('fw.restoreHint', {
                                    source: r.source,
                                    action: t(r.action === 'allow' ? 'fw.allow' : 'fw.deny'),
                                  }),
                                  confirmText: t('fw.restore'),
                                  destructive: r.action === 'deny',
                                }}
                                onClick={async () => {
                                  try {
                                    await api.post('/firewall/rules/' + r.id + '/restore', {});
                                    toast.success(t('common.success'));
                                  } finally {
                                    await load();
                                  }
                                }}
                              >
                                {t('fw.restore')}
                              </AsyncButton>
                            )}
                            <AsyncButton
                              variant="ghost"
                              size="icon-sm"
                              disabled={
                                busy ||
                                (r.verified ? !canEdit : !data?.can_forget || !r.forgettable)
                              }
                              aria-label={t(r.verified ? 'common.delete' : 'fw.forget')}
                              title={t(r.verified ? 'common.delete' : 'fw.forget')}
                              confirm={{
                                title: r.verified
                                  ? t('fw.deleteRuleTitle', { port: `${r.port}/${r.protocol}` })
                                  : t('fw.forget'),
                                description: t(r.verified ? 'fw.deleteRuleDesc' : 'fw.forgetHint'),
                                confirmText: t(r.verified ? 'common.delete' : 'fw.forget'),
                                destructive: true,
                              }}
                              onClick={() => handleDeleteRule(r)}
                            >
                              <Trash2 className="text-destructive" />
                            </AsyncButton>
                          </div>
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>

          {/* Host Detected Rules & Raw Diagnostics */}
          {(hostRules.length > 0 || reports.length > 0) && (
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-sm">
                  <TerminalWindow className="size-4 text-muted-foreground" />
                  {t('fw.hostRules')}
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                {hostRules.length > 0 && (
                  <div className="overflow-hidden rounded-md border">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>{t('fw.portProtocol')}</TableHead>
                          <TableHead>{t('fw.policy')}</TableHead>
                          <TableHead>{t('fw.source')}</TableHead>
                          <TableHead>{t('fw.comment')}</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {hostRules.map((r, idx) => (
                          <TableRow key={idx}>
                            <TableCell className="font-mono font-medium tabular-nums">
                              {r.port}
                            </TableCell>
                            <TableCell>
                              <Badge
                                variant={
                                  r.action === 'ACCEPT'
                                    ? 'success'
                                    : r.action === 'DROP' || r.action === 'REJECT'
                                      ? 'destructive'
                                      : 'secondary'
                                }
                                dot
                              >
                                {r.action}
                              </Badge>
                            </TableCell>
                            <TableCell className="font-mono text-xs tabular-nums">
                              {r.source}
                            </TableCell>
                            <TableCell className="text-xs text-muted-foreground">
                              {r.comment}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                )}

                {reports.length > 0 && (
                  <div className="space-y-2">
                    {reports.map((report) => (
                      <details
                        key={report.tool}
                        className="rounded-md border border-border bg-muted/25 p-3"
                      >
                        <summary className="cursor-pointer font-mono text-xs font-medium">
                          {report.tool} {report.error ? `· ${t('common.failed')}` : ''}
                        </summary>
                        <pre className="mt-3 max-h-72 overflow-auto font-mono text-xs break-all whitespace-pre-wrap text-muted-foreground">
                          {report.text || '—'}
                          {report.truncated ? ' …' : ''}
                        </pre>
                      </details>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          )}
        </>
      )}

      {/* Add Firewall Rule Modal */}
      <Dialog open={modal} onOpenChange={setModal}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{t('fw.addRuleTitle')}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            {/* Common Port Presets */}
            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">{t('fw.presets')}</Label>
              <div className="flex flex-wrap gap-1.5">
                {PORT_PRESETS.map((preset) => (
                  <button
                    key={preset.port}
                    type="button"
                    onClick={() => {
                      setPort(preset.port);
                      setProtocol(preset.protocol);
                      setComment(preset.comment);
                    }}
                    className={cn(
                      'rounded-md border px-2.5 py-1 font-mono text-xs transition-colors',
                      port === preset.port
                        ? 'border-primary bg-primary/10 text-primary'
                        : 'border-border bg-card text-muted-foreground hover:border-foreground/30 hover:text-foreground',
                    )}
                  >
                    {preset.port} {preset.comment}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="space-y-1.5 sm:col-span-2">
                <Label className="text-xs font-medium">{t('fw.portLabel')}</Label>
                <Input
                  value={port}
                  onChange={(e) => setPort(e.target.value)}
                  placeholder={t('fw.portPlaceholder')}
                  className="font-mono"
                />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs font-medium">{t('fw.protocolLabel')}</Label>
                <NativeSelect
                  value={protocol}
                  onChange={(e) => setProtocol(e.target.value as 'tcp' | 'udp' | 'any')}
                >
                  <NativeSelectOption value="tcp">TCP</NativeSelectOption>
                  <NativeSelectOption value="udp">UDP</NativeSelectOption>
                  <NativeSelectOption value="any">TCP / UDP</NativeSelectOption>
                </NativeSelect>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label className="text-xs font-medium">{t('fw.policy')}</Label>
                <div className="grid grid-cols-2 gap-1.5 rounded-md border border-border bg-muted/40 p-1">
                  <button
                    type="button"
                    onClick={() => setAction('allow')}
                    className={cn(
                      'rounded px-3 py-1.5 text-xs font-medium transition-colors',
                      action === 'allow'
                        ? 'bg-card text-emerald-600 shadow-xs dark:text-emerald-400'
                        : 'text-muted-foreground hover:text-foreground',
                    )}
                  >
                    {t('fw.allow')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setAction('deny')}
                    className={cn(
                      'rounded px-3 py-1.5 text-xs font-medium transition-colors',
                      action === 'deny'
                        ? 'bg-card text-destructive shadow-xs'
                        : 'text-muted-foreground hover:text-foreground',
                    )}
                  >
                    {t('fw.deny')}
                  </button>
                </div>
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs font-medium">{t('fw.source')}</Label>
                <Input
                  value={source}
                  onChange={(e) => setSource(e.target.value)}
                  placeholder="0.0.0.0/0"
                  className="font-mono"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs font-medium">{t('fw.comment')}</Label>
              <Input
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                placeholder={t('fw.commentPlaceholder')}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setModal(false)}>
              {t('common.cancel')}
            </Button>
            <AsyncButton
              disabled={!canEdit}
              confirm={
                action === 'deny'
                  ? {
                      title: t('fw.denyTitle', { port }),
                      description: t('fw.denyWarning'),
                      destructive: true,
                    }
                  : undefined
              }
              onClick={handleCreateRule}
            >
              {t('common.create')}
            </AsyncButton>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
