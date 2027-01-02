import { useCallback, useEffect, useState } from 'react';
import { Key, Play, ShieldCheck } from '@phosphor-icons/react';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/common/async-button';
import { CopyButton } from '@/components/common/copy-button';
import { NativeInput } from '@/components/ui/native-input';
import { Spinner } from '@/components/ui/spinner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import { formatTimestamp } from '@/lib/format';

const rpcMethods = {
  ping: 'agx.ping',
  telemetry: 'agx.metrics',
  distro: 'agx.distro',
  'services.scan': 'agx.services',
  'service.control': 'agx.control',
  'docker.list': 'agx.containers',
  'docker.action': 'agx.containerAction',
  'firewall.status': 'agx.firewall',
  'files.list': 'agx.files',
  'logs.tail': 'agx.logs',
} as const;

const rpcActions = {
  status: 'common.status',
  start: 'apps.start',
  stop: 'apps.stop',
  restart: 'apps.restart',
  reload: 'apps.reload',
} as const;

interface AgentStatus {
  enrolled: boolean;
  endpoint: string;
  default_endpoint: string;
  binding: string | null;
  agent_version?: string;
  os_info?: string;
  last_heartbeat_at?: number;
  created_at?: number;
}

interface EnrollBundle {
  binding: string;
  token: string;
  ca_pem: string;
  server_cert_pem: string;
  server_key_pem: string;
  bootstrap_command: string;
}

interface Props {
  node: { id: number; name: string; host: string };
  onClose: () => void;
  onUpdated: () => Promise<void>;
}

function validAgentURL(address: string) {
  if (!address.startsWith('https://') || /[\s?#]/.test(address) || !URL.canParse(address))
    return false;
  const url = new URL(address);
  return !!url.hostname && !url.username && !url.password && url.port !== '0';
}

export function NodeAgentDialog({ node, onClose, onUpdated }: Props) {
  const { t } = useI18n();
  const [status, setStatus] = useState<AgentStatus | null>(null);
  const [statusError, setStatusError] = useState('');
  const [address, setAddress] = useState<string>();
  const endpoint = (address ?? status?.endpoint ?? '').trim();
  const validAddress = validAgentURL(endpoint);
  const editingAddress = !!status && endpoint !== status.endpoint;
  const [enrolling, setEnrolling] = useState(false);
  const [terminal, setTerminal] = useState(false);
  const [bundle, setBundle] = useState<EnrollBundle | null>(null);
  const [method, setMethod] = useState('ping');
  const [rpcTarget, setRpcTarget] = useState('');
  const [rpcAction, setRpcAction] = useState<keyof typeof rpcActions>('status');
  const [executing, setExecuting] = useState(false);
  const [rpcOutput, setRpcOutput] = useState('');

  const load = useCallback(async () => {
    setStatusError('');
    try {
      const next = await api.get<AgentStatus>(`/nodes/${node.id}/agent`);
      setStatus(next);
      setBundle((previous) => (previous?.binding === next.binding ? previous : null));
    } catch (e) {
      setStatus(null);
      setStatusError(errorMessage(e));
    }
  }, [node.id]);

  useEffect(() => {
    let current = true;
    queueMicrotask(() => {
      if (current) void load();
    });
    return () => {
      current = false;
    };
  }, [load]);

  async function enroll() {
    if (!status || !validAddress) return;
    setEnrolling(true);
    try {
      const res = await api.post<EnrollBundle>(`/nodes/${node.id}/enroll`, {
        endpoint,
        binding: status.binding,
        host: node.host,
      });
      setAddress(undefined);
      setTerminal(false);
      setRpcOutput('');
      setBundle(res);
      toast.success(t('agx.enrolled'));
      await Promise.all([load(), onUpdated()]);
    } catch (e) {
      toast.error(errorMessage(e));
      await Promise.all([load(), onUpdated()]);
    } finally {
      setEnrolling(false);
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
    if (!status?.binding) return;
    setExecuting(true);
    setRpcOutput('');
    try {
      const res = await api.post<{ latency_ms: number; data: unknown }>(`/nodes/${node.id}/rpc`, {
        method,
        params: buildParams(),
        binding: status.binding,
      });
      setRpcOutput(JSON.stringify(res, null, 2));
      await Promise.all([load(), onUpdated()]);
    } catch (e) {
      setRpcOutput(errorMessage(e));
      await Promise.all([load(), onUpdated()]);
    } finally {
      setExecuting(false);
    }
  }

  const needsTarget = ['files.list', 'docker.action', 'service.control', 'logs.tail'].includes(
    method,
  );
  const needsAction = ['docker.action', 'service.control'].includes(method);

  return (
    <Dialog open onOpenChange={(o) => !o && !enrolling && onClose()}>
      <DialogContent
        showCloseButton={!enrolling}
        className="max-h-[86vh] max-w-3xl overflow-y-auto"
      >
        <DialogHeader>
          <div className="flex flex-wrap items-center justify-between gap-2 pr-8">
            <DialogTitle className="flex items-center gap-2">
              <ShieldCheck className="size-4 text-primary" />
              {t('agx.title', { name: node.name })}
            </DialogTitle>
            <div className="flex flex-wrap items-center gap-1.5">
              {status?.enrolled && (
                <Badge variant="outline" className="text-xs">
                  {t('agx.storedToken')}
                </Badge>
              )}
              {status ? (
                <Badge variant={status.enrolled ? 'success' : 'secondary'}>
                  {status.enrolled ? t('agx.enrolled') : t('agx.notEnrolled')}
                </Badge>
              ) : (
                !statusError && <Spinner />
              )}
            </div>
          </div>
        </DialogHeader>

        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border bg-muted/25 p-3 text-xs">
            <div className="min-w-0 flex-1 basis-64 space-y-1.5">
              {status && (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Label htmlFor="agent-address">{t('agx.address')}</Label>
                    {editingAddress ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={enrolling || executing}
                        onClick={() => setAddress(undefined)}
                      >
                        {t('agx.revertAddress')}
                      </Button>
                    ) : (
                      endpoint !== status.default_endpoint && (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={enrolling || executing}
                          onClick={() => setAddress(status.default_endpoint)}
                        >
                          {t('agx.defaultAddress')}
                        </Button>
                      )
                    )}
                  </div>
                  <Input
                    type="url"
                    id="agent-address"
                    value={address ?? status.endpoint}
                    maxLength={256}
                    disabled={enrolling || executing}
                    onChange={(event) => setAddress(event.target.value)}
                    aria-invalid={!validAddress}
                    placeholder={status.default_endpoint}
                    className="font-mono"
                  />
                  {!validAddress && (
                    <p role="alert" className="text-destructive">
                      {t('agx.addressHint')}
                    </p>
                  )}
                  {editingAddress && status.enrolled && (
                    <p className="text-muted-foreground wrap-anywhere">
                      {t('agx.currentAddress', { address: status.endpoint })}
                    </p>
                  )}
                </>
              )}
              {status?.enrolled && (
                <div className="text-muted-foreground">
                  {status.agent_version ? `v${status.agent_version}` : '—'} ·{' '}
                  {status.os_info || '—'} ·{' '}
                  {status.last_heartbeat_at ? formatTimestamp(status.last_heartbeat_at) : '—'}
                </div>
              )}
            </div>
            {statusError ? (
              <div className="flex flex-wrap items-center gap-2">
                <span role="alert" className="break-words text-destructive">
                  {statusError}
                </span>
                <AsyncButton size="sm" variant="outline" onClick={load}>
                  {t('common.refresh')}
                </AsyncButton>
              </div>
            ) : (
              status && (
                <AsyncButton
                  size="sm"
                  disabled={executing || !validAddress}
                  confirm={
                    status.enrolled
                      ? {
                          title: t('agx.reEnroll') + ' · ' + node.name,
                          description: t('agx.rotateCredentials') + '\n' + endpoint,
                          destructive: true,
                        }
                      : undefined
                  }
                  onClick={enroll}
                >
                  <Key className="size-3.5" />
                  {status.enrolled ? t('agx.reEnroll') : t('agx.enroll')}
                </AsyncButton>
              )
            )}
          </div>

          {bundle && !editingAddress && (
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
                <pre className="overflow-auto rounded border bg-muted/40 p-2.5 font-mono text-xs break-all whitespace-pre-wrap">
                  {bundle.bootstrap_command + (terminal ? ' --allow-terminal' : '')}
                </pre>
              </div>
              <label className="flex items-start gap-2 text-xs text-muted-foreground">
                <NativeInput
                  type="checkbox"
                  className="mt-0.5 accent-primary"
                  checked={terminal}
                  onChange={(e) => setTerminal(e.target.checked)}
                />
                <span>
                  {t('agx.terminalScope')} {t('agx.logPermission')}
                </span>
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

          {status?.enrolled && !enrolling && !editingAddress && (
            <div className="space-y-3 rounded-md border p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold">{t('agx.rpcConsole')}</span>
                <code className="text-xs text-muted-foreground">{method}</code>
              </div>
              <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
                <NativeSelect
                  aria-label={t('agx.rpcMethod')}
                  disabled={executing}
                  value={method}
                  onChange={(e) => {
                    const next = e.target.value;
                    setMethod(next);
                    setRpcTarget('');
                    setRpcOutput('');
                    if (next === 'docker.action') setRpcAction('restart');
                    else if (next === 'service.control') setRpcAction('status');
                  }}
                >
                  {Object.entries(rpcMethods).map(([name, key]) => (
                    <NativeSelectOption key={name} value={name}>
                      {t(key)}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
                <AsyncButton
                  size="sm"
                  disabled={executing || (needsAction && !rpcTarget.trim())}
                  confirm={
                    needsAction && rpcAction !== 'status'
                      ? {
                          title: node.name + ' · ' + t(rpcActions[rpcAction]),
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
                    disabled={executing}
                    aria-label={
                      method === 'files.list'
                        ? t('fs.folder')
                        : method === 'docker.action'
                          ? t('containers.containerName')
                          : t('common.serviceUnit')
                    }
                    value={rpcTarget}
                    onChange={(e) => setRpcTarget(e.target.value)}
                    placeholder={
                      method === 'files.list'
                        ? '/'
                        : method === 'docker.action'
                          ? t('containers.containerName')
                          : 'nginx / docker / armilore'
                    }
                  />
                  {needsAction && (
                    <NativeSelect
                      wrapperClassName="sm:col-span-4"
                      aria-label={t('common.actions')}
                      disabled={executing}
                      value={rpcAction}
                      onChange={(e) => setRpcAction(e.target.value as keyof typeof rpcActions)}
                    >
                      {Object.entries(rpcActions).map(([action, key]) =>
                        method === 'service.control' ||
                        (action !== 'status' && action !== 'reload') ? (
                          <NativeSelectOption key={action} value={action}>
                            {t(key)}
                          </NativeSelectOption>
                        ) : null,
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
