import { useCallback, useEffect, useState } from 'react';
import { Key, Play, ShieldCheck } from '@phosphor-icons/react';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/async-button';
import { CopyButton } from '@/components/copy-button';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import { formatTimestamp } from '@/lib/format';

interface AgentStatus {
  enrolled: boolean;
  binding?: string;
  has_stored_token?: boolean;
  agent_version?: string;
  os_info?: string;
  last_heartbeat_at?: number;
  created_at?: number;
}

interface EnrollBundle {
  endpoint: string;
  token: string;
  ca_pem: string;
  server_cert_pem: string;
  server_key_pem: string;
  bootstrap_command: string;
}

interface Props {
  node: { id: number; name: string; host: string; endpoint?: string };
  onClose: () => void;
  onUpdated: () => Promise<void>;
}

export function NodeAgentDialog({ node, onClose, onUpdated }: Props) {
  const { t } = useI18n();
  const [status, setStatus] = useState<AgentStatus | null>(null);
  const [terminal, setTerminal] = useState(false);
  const [bundle, setBundle] = useState<EnrollBundle | null>(null);
  const [method, setMethod] = useState('ping');
  const [rpcToken, setRpcToken] = useState('');
  const [rpcTarget, setRpcTarget] = useState('');
  const [rpcAction, setRpcAction] = useState('status');
  const [rpcOutput, setRpcOutput] = useState('');

  const load = useCallback(async () => {
    try {
      setStatus(await api.get<AgentStatus>(`/nodes/${node.id}/agent`));
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }, [node.id]);

  useEffect(() => {
    queueMicrotask(() => {
      void load();
    });
  }, [load]);

  async function enroll() {
    try {
      const res = await api.post<EnrollBundle>(`/nodes/${node.id}/enroll`, {});
      setTerminal(false);
      setBundle(res);
      setRpcToken('');
      toast.success(t('agx.enrolled'));
      await Promise.all([load(), onUpdated()]);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  function buildParams(): Record<string, unknown> {
    if (method === 'files.list') return { path: rpcTarget.trim() || '/' };
    if (method === 'docker.action') return { target: rpcTarget.trim(), action: rpcAction };
    if (method === 'service.control') return { unit: rpcTarget.trim(), action: rpcAction };
    if (method === 'logs.tail') return { unit: rpcTarget.trim() || 'armilore', lines: 80 };
    return {};
  }

  async function runRpc() {
    if (!status?.has_stored_token && !rpcToken.trim()) {
      toast.error('Agent Bearer Token required');
      return;
    }
    try {
      const res = await api.post<{ latency_ms: number; data: unknown }>(`/nodes/${node.id}/rpc`, {
        method,
        params: buildParams(),
        binding: status?.binding,
        token: rpcToken.trim(),
      });
      setRpcOutput(JSON.stringify(res, null, 2));
      await Promise.all([load(), onUpdated()]);
    } catch (e) {
      setRpcOutput(errorMessage(e));
    }
  }

  const needsTarget = ['files.list', 'docker.action', 'service.control', 'logs.tail'].includes(
    method,
  );
  const needsAction = ['docker.action', 'service.control'].includes(method);

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[86vh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <div className="flex flex-wrap items-center justify-between gap-2 pr-8">
            <DialogTitle className="flex items-center gap-2">
              <ShieldCheck className="size-4 text-primary" />
              {t('agx.title', { name: node.name })}
            </DialogTitle>
            <div className="flex items-center gap-1.5">
              {status?.has_stored_token && (
                <Badge variant="outline" className="text-2xs">
                  {t('agx.storedToken')}
                </Badge>
              )}
              <Badge variant={status?.enrolled ? 'success' : 'secondary'} dot>
                {status?.enrolled ? t('agx.enrolled') : t('agx.notEnrolled')}
              </Badge>
            </div>
          </div>
        </DialogHeader>

        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border bg-muted/25 p-3 text-xs">
            <div className="space-y-0.5">
              <div className="font-mono">{node.endpoint || `https://${node.host}:18443`}</div>
              {status?.enrolled && (
                <div className="text-muted-foreground">
                  {status.agent_version ? `v${status.agent_version}` : '—'} ·{' '}
                  {status.os_info || '—'} ·{' '}
                  {status.last_heartbeat_at ? formatTimestamp(status.last_heartbeat_at) : '—'}
                </div>
              )}
            </div>
            <AsyncButton size="sm" onClick={enroll}>
              <Key className="size-3.5" />
              {status?.enrolled ? t('agx.reEnroll') : t('agx.enroll')}
            </AsyncButton>
          </div>

          {bundle && (
            <div className="space-y-3 rounded-md border p-3">
              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <Label className="text-xs font-semibold">{t('agx.bootstrapCmd')}</Label>
                  <CopyButton
                    text={bundle.bootstrap_command + (terminal ? ' --allow-terminal' : '')}
                    size="xs"
                    variant="outline"
                    showLabel
                  />
                </div>
                <pre className="overflow-auto rounded border bg-muted/40 p-2.5 font-mono text-[11px] break-all whitespace-pre-wrap">
                  {bundle.bootstrap_command + (terminal ? ' --allow-terminal' : '')}
                </pre>
              </div>
              <label className="flex items-start gap-2 text-xs text-muted-foreground">
                <input
                  type="checkbox"
                  className="mt-0.5 accent-primary"
                  checked={terminal}
                  onChange={(e) => setTerminal(e.target.checked)}
                />
                {t('agx.terminalScope')}
              </label>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {[
                  [t('agx.caPem'), bundle.ca_pem],
                  [t('agx.serverCert'), bundle.server_cert_pem],
                  [t('agx.serverKey'), bundle.server_key_pem],
                  ['agent.token (0600)', bundle.token],
                ].map(([label, pem]) => (
                  <div
                    key={label}
                    className="flex items-center justify-between rounded border px-2.5 py-2 text-xs"
                  >
                    <span className="truncate font-medium">{label}</span>
                    <CopyButton text={pem} size="xs" variant="ghost" />
                  </div>
                ))}
              </div>
            </div>
          )}

          {status?.enrolled && (
            <div className="space-y-3 rounded-md border p-3">
              <Label className="text-xs font-semibold">{t('agx.rpcConsole')}</Label>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
                <NativeSelect
                  wrapperClassName="sm:col-span-4"
                  value={method}
                  onChange={(e) => {
                    const next = e.target.value;
                    setMethod(next);
                    if (next === 'docker.action') setRpcAction('restart');
                    else if (next === 'service.control') setRpcAction('status');
                  }}
                >
                  <NativeSelectOption value="ping">ping</NativeSelectOption>
                  <NativeSelectOption value="telemetry">telemetry</NativeSelectOption>
                  <NativeSelectOption value="distro">distro</NativeSelectOption>
                  <NativeSelectOption value="services.scan">services.scan</NativeSelectOption>
                  <NativeSelectOption value="service.control">service.control</NativeSelectOption>
                  <NativeSelectOption value="docker.list">docker.list</NativeSelectOption>
                  <NativeSelectOption value="docker.action">docker.action</NativeSelectOption>
                  <NativeSelectOption value="firewall.status">firewall.status</NativeSelectOption>
                  <NativeSelectOption value="files.list">files.list</NativeSelectOption>
                  <NativeSelectOption value="logs.tail">logs.tail</NativeSelectOption>
                </NativeSelect>
                <Input
                  type="password"
                  className="font-mono sm:col-span-6"
                  placeholder={status.has_stored_token ? t('agx.tokenOptional') : 'aagt_...'}
                  value={rpcToken}
                  onChange={(e) => setRpcToken(e.target.value)}
                />
                <AsyncButton
                  size="sm"
                  className="sm:col-span-2"
                  disabled={needsAction && !rpcTarget.trim()}
                  confirm={
                    needsAction && rpcAction !== 'status'
                      ? {
                          title: node.name + ' · ' + rpcAction,
                          description: rpcTarget.trim(),
                          destructive: rpcAction !== 'start',
                        }
                      : undefined
                  }
                  onClick={runRpc}
                >
                  <Play className="size-3.5" />
                  {t('agx.runRpc')}
                </AsyncButton>
              </div>
              {needsTarget && (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
                  <Input
                    className={needsAction ? 'font-mono sm:col-span-8' : 'font-mono sm:col-span-12'}
                    value={rpcTarget}
                    onChange={(e) => setRpcTarget(e.target.value)}
                    placeholder={
                      method === 'files.list'
                        ? '/opt/armilore'
                        : method === 'docker.action'
                          ? 'container name or ID'
                          : 'nginx / docker / armilore'
                    }
                  />
                  {needsAction && (
                    <NativeSelect
                      wrapperClassName="sm:col-span-4"
                      value={rpcAction}
                      onChange={(e) => setRpcAction(e.target.value)}
                    >
                      {method === 'service.control' && (
                        <NativeSelectOption value="status">status</NativeSelectOption>
                      )}
                      <NativeSelectOption value="start">start</NativeSelectOption>
                      <NativeSelectOption value="stop">stop</NativeSelectOption>
                      <NativeSelectOption value="restart">restart</NativeSelectOption>
                      {method === 'service.control' && (
                        <NativeSelectOption value="reload">reload</NativeSelectOption>
                      )}
                    </NativeSelect>
                  )}
                </div>
              )}
              {rpcOutput && (
                <pre className="max-h-60 overflow-auto rounded border bg-muted/40 p-3 font-mono text-xs whitespace-pre-wrap">
                  {rpcOutput}
                </pre>
              )}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
