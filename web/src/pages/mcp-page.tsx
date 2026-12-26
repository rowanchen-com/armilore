import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowsClockwise,
  Check,
  ClockCounterClockwise,
  Code,
  Key as KeyRound,
  PlugsConnected,
  Plus,
  Trash as Trash2,
} from '@phosphor-icons/react';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/async-button';
import { CopyButton } from '@/components/copy-button';
import { OneTimeSecret } from '@/components/one-time-secret';
import { StatusBadge } from '@/components/status-badge';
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
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import { copyText } from '@/lib/clipboard';
import { formatTimestamp } from '@/lib/format';
import { cn } from '@/lib/utils';

interface McpTool {
  name: string;
  scope: 'read' | 'write' | string;
  description: string;
}

interface McpKey {
  id: number;
  name: string;
  tools: string[];
  enabled: boolean;
  expires_at: number;
  last_used_at?: number | null;
  created_at: number;
}

interface McpLogRow {
  id: number;
  key_name: string;
  actor: string;
  tool: string;
  status: string;
  client_ip: string;
  duration_ms: number;
  created_at: number;
}

interface McpData {
  enabled: boolean;
  protocol_version?: string;
  endpoint: string;
  tools: McpTool[];
  keys: McpKey[];
  history: McpLogRow[];
}

export function McpPage() {
  const { t } = useI18n();
  const [data, setData] = useState<McpData | null>(null);
  const [loading, setLoading] = useState(true);
  const [modal, setModal] = useState(false);
  const [keyName, setKeyName] = useState('');
  const [ttlDays, setTtlDays] = useState('90');
  const [selectedTools, setSelectedTools] = useState<string[]>([]);
  const [createdToken, setCreatedToken] = useState<string | null>(null);
  const [toggling, setToggling] = useState(false);
  const [togglingKeyId, setTogglingKeyId] = useState<number | null>(null);
  const [copiedSnippet, setCopiedSnippet] = useState(false);
  const [loadedAt, setLoadedAt] = useState(0);

  const load = useCallback(
    () =>
      api
        .get<McpData>('/mcp')
        .then((res) => {
          setData(res);
          setLoadedAt(Math.floor(Date.now() / 1000));
        })
        .catch((err: unknown) => {
          toast.error(errorMessage(err));
        })
        .finally(() => {
          setLoading(false);
        }),
    [],
  );

  useEffect(() => {
    void load();
  }, [load]);

  function refresh() {
    setLoading(true);
    void load();
  }

  const readTools = useMemo(
    () => (data?.tools || []).filter((tl) => tl.scope === 'read'),
    [data?.tools],
  );
  const writeTools = useMemo(
    () => (data?.tools || []).filter((tl) => tl.scope === 'write'),
    [data?.tools],
  );

  function openCreateModal() {
    setCreatedToken(null);
    setKeyName('');
    setTtlDays('90');
    setSelectedTools(readTools.map((tl) => tl.name));
    setModal(true);
  }

  function applyPreset(preset: 'readonly' | 'ops' | 'full') {
    const allRead = readTools.map((tl) => tl.name);
    if (preset === 'readonly') {
      setSelectedTools(allRead);
    } else if (preset === 'ops') {
      setSelectedTools([
        ...allRead,
        ...writeTools
          .filter(
            (tl) => tl.name === 'armilore.apps.operate' || tl.name === 'armilore.backups.create',
          )
          .map((tl) => tl.name),
      ]);
    } else {
      setSelectedTools((data?.tools || []).map((tl) => tl.name));
    }
  }

  function toggleTool(name: string) {
    setSelectedTools((prev) =>
      prev.includes(name) ? prev.filter((item) => item !== name) : [...prev, name],
    );
  }

  async function toggleMcp(enabled: boolean) {
    if (toggling) return;
    setToggling(true);
    try {
      await api.post('/mcp/toggle', { enabled });
      await load();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setToggling(false);
    }
  }

  async function createKey() {
    if (!keyName.trim()) {
      toast.error(t('mcp.nameRequired'));
      return;
    }
    if (selectedTools.length === 0) {
      toast.error(t('mcp.toolsRequired'));
      return;
    }
    try {
      const res = await api.post<{ id: number; token: string }>('/mcp/keys', {
        name: keyName.trim(),
        tools: selectedTools,
        ttl_days: Number(ttlDays) || 90,
      });
      setCreatedToken(res.token);
      setKeyName('');
      await load();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  async function toggleKey(key: McpKey, enabled: boolean) {
    if (togglingKeyId !== null) return;
    setTogglingKeyId(key.id);
    try {
      await api.put(`/mcp/keys/${key.id}`, { enabled });
      toast.success(t(enabled ? 'mcp.keyEnabled' : 'mcp.keyDisabled'));
      await load();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setTogglingKeyId(null);
    }
  }

  async function deleteKey(key: McpKey) {
    try {
      await api.delete(`/mcp/keys/${key.id}`);
      await load();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  const fullEndpoint = `${window.location.origin}${data?.endpoint || ''}`;

  function buildClientConfig(tokenPlaceholder: string) {
    return JSON.stringify(
      {
        mcpServers: {
          armilore: {
            url: fullEndpoint,
            headers: {
              Authorization: `Bearer ${tokenPlaceholder}`,
            },
          },
        },
      },
      null,
      2,
    );
  }

  async function copyClientConfig(tokenPlaceholder: string) {
    const ok = await copyText(buildClientConfig(tokenPlaceholder));
    if (ok) {
      setCopiedSnippet(true);
      toast.success(t('mcp.configCopied'));
      window.setTimeout(() => setCopiedSnippet(false), 1800);
    } else {
      toast.error(t('common.copyFailed'));
    }
  }

  const writeToolSet = useMemo(() => new Set(writeTools.map((tl) => tl.name)), [writeTools]);

  return (
    <div className="space-y-grid">
      {/* Gateway Status Banner */}
      <Card>
        <CardHeader className="flex-wrap gap-3">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2.5">
              <CardTitle className="flex items-center gap-2">
                <PlugsConnected className="size-4.5 text-primary" />
                {t('nav.mcp')}
              </CardTitle>
              <Badge variant={data?.enabled ? 'success' : 'secondary'} dot>
                {data?.enabled ? t('status.enabled') : t('status.disabled')}
              </Badge>
              {data?.protocol_version && (
                <Badge variant="outline" className="font-mono text-[11px]">
                  MCP {data.protocol_version}
                </Badge>
              )}
            </div>
            <div className="truncate font-mono text-xs text-muted-foreground tabular-nums">
              {fullEndpoint}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <CopyButton variant="outline" size="sm" text={fullEndpoint} showLabel />
            <Button
              variant="outline"
              size="sm"
              onClick={() => void copyClientConfig('<YOUR_AMCP_KEY>')}
            >
              {copiedSnippet ? (
                <Check weight="bold" className="size-3.5 text-emerald-600" />
              ) : (
                <Code className="size-3.5" />
              )}
              {t('mcp.copyClientConfig')}
            </Button>
            <div className="flex items-center gap-2 rounded-md border border-border bg-muted/35 px-3 py-1.5">
              {toggling && <Spinner className="size-3.5 text-muted-foreground" />}
              <Switch
                checked={!!data?.enabled}
                disabled={toggling || !data}
                aria-busy={toggling || undefined}
                onCheckedChange={(v) => void toggleMcp(v)}
              />
            </div>
          </div>
        </CardHeader>
      </Card>

      {/* Keys + Registered Tools */}
      <div className="grid grid-cols-1 gap-grid xl:grid-cols-12">
        <Card className="xl:col-span-7">
          <CardHeader>
            <CardTitle className="text-sm">
              <KeyRound className="size-4 text-primary" />
              {t('mcp.accessKeys')}
            </CardTitle>
            <Button size="sm" onClick={openCreateModal}>
              <Plus weight="bold" />
              {t('mcp.issueKey')}
            </Button>
          </CardHeader>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('common.name')}</TableHead>
                  <TableHead>{t('mcp.toolCount')}</TableHead>
                  <TableHead>{t('common.status')}</TableHead>
                  <TableHead>{t('mcp.lastUsed')}</TableHead>
                  <TableHead>{t('mcp.expiresAt')}</TableHead>
                  <TableHead className="text-right">{t('common.actions')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(data?.keys || []).length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={6} className="py-8 text-center text-muted-foreground">
                      {t('common.empty')}
                    </TableCell>
                  </TableRow>
                ) : (
                  (data?.keys || []).map((k) => {
                    const writeCount = k.tools.filter((tl) => writeToolSet.has(tl)).length;
                    const readCount = k.tools.length - writeCount;
                    const expired = loadedAt > 0 && k.expires_at > 0 && k.expires_at <= loadedAt;
                    return (
                      <TableRow key={k.id}>
                        <TableCell className="font-medium">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span>{k.name}</span>
                            {expired && <Badge variant="destructive">{t('mcp.expired')}</Badge>}
                          </div>
                        </TableCell>
                        <TableCell>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Badge variant="outline" className="font-mono text-[11px] tabular-nums">
                              {readCount} {t('mcp.scopeRead')}
                            </Badge>
                            {writeCount > 0 && (
                              <Badge
                                variant="warning"
                                className="font-mono text-[11px] tabular-nums"
                              >
                                {writeCount} {t('mcp.scopeWrite')}
                              </Badge>
                            )}
                          </div>
                        </TableCell>
                        <TableCell>
                          <Switch
                            checked={k.enabled}
                            disabled={togglingKeyId !== null}
                            onCheckedChange={(v) => void toggleKey(k, v)}
                          />
                        </TableCell>
                        <TableCell className="font-mono text-xs text-muted-foreground tabular-nums">
                          {k.last_used_at ? formatTimestamp(k.last_used_at) : '—'}
                        </TableCell>
                        <TableCell className="font-mono text-xs tabular-nums">
                          {formatTimestamp(k.expires_at)}
                        </TableCell>
                        <TableCell className="text-right">
                          <AsyncButton
                            variant="ghost"
                            size="icon-sm"
                            aria-label={t('common.delete')}
                            title={t('common.delete')}
                            confirm={{
                              title: t('mcp.deleteKeyTitle', { name: k.name }),
                              description: t('mcp.deleteKeyDesc'),
                              confirmText: t('common.delete'),
                              destructive: true,
                            }}
                            onClick={() => deleteKey(k)}
                          >
                            <Trash2 className="text-destructive" />
                          </AsyncButton>
                        </TableCell>
                      </TableRow>
                    );
                  })
                )}
              </TableBody>
            </Table>
          </CardContent>
        </Card>

        <Card className="xl:col-span-5">
          <CardHeader>
            <CardTitle className="text-sm">{t('mcp.registeredTools')}</CardTitle>
            <span className="font-mono text-xs text-muted-foreground tabular-nums">
              {(data?.tools || []).length}
            </span>
          </CardHeader>
          <CardContent className="max-h-[420px] space-y-2 overflow-y-auto">
            {(data?.tools || []).map((tool) => (
              <div key={tool.name} className="rounded-md border border-border bg-muted/30 p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-xs font-semibold tabular-nums">{tool.name}</span>
                  <Badge variant={tool.scope === 'write' ? 'warning' : 'outline'}>
                    {tool.scope === 'write' ? t('mcp.scopeWrite') : t('mcp.scopeRead')}
                  </Badge>
                </div>
                <p className="mt-1 text-xs text-subtle-foreground">{tool.description}</p>
              </div>
            ))}
          </CardContent>
        </Card>
      </div>

      {/* Live MCP RPC Audit History */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-sm">
            <ClockCounterClockwise className="size-4 text-primary" />
            {t('mcp.callHistory')}
          </CardTitle>
          <Button variant="outline" size="sm" disabled={loading} onClick={refresh}>
            <ArrowsClockwise
              weight="regular"
              className={cn('size-3.5', loading && 'animate-spin')}
            />
            {t('common.refresh')}
          </Button>
        </CardHeader>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('logs.time')}</TableHead>
                <TableHead>{t('mcp.keyName')}</TableHead>
                <TableHead>{t('mcp.tool')}</TableHead>
                <TableHead>{t('logs.clientIp')}</TableHead>
                <TableHead>{t('logs.duration')}</TableHead>
                <TableHead className="text-right">{t('common.status')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(data?.history || []).length === 0 ? (
                <TableRow>
                  <TableCell colSpan={6} className="py-8 text-center text-muted-foreground">
                    {t('mcp.emptyHistory')}
                  </TableCell>
                </TableRow>
              ) : (
                (data?.history || []).map((row) => (
                  <TableRow key={row.id}>
                    <TableCell className="font-mono text-xs text-muted-foreground tabular-nums">
                      {formatTimestamp(row.created_at)}
                    </TableCell>
                    <TableCell className="font-medium">{row.key_name}</TableCell>
                    <TableCell className="font-mono text-xs">{row.tool}</TableCell>
                    <TableCell className="font-mono text-xs text-muted-foreground tabular-nums">
                      {row.client_ip}
                    </TableCell>
                    <TableCell className="font-mono text-xs text-muted-foreground tabular-nums">
                      {row.duration_ms} ms
                    </TableCell>
                    <TableCell className="text-right">
                      <StatusBadge status={row.status} />
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {/* Issue Key Centered Dialog */}
      <Dialog
        open={modal}
        onOpenChange={(o) => {
          setModal(o);
          if (!o) setCreatedToken(null);
        }}
      >
        <DialogContent
          scrollable={false}
          className="flex max-h-[85vh] max-w-2xl flex-col overflow-hidden p-0"
        >
          <DialogHeader className="border-b border-border px-6 py-4">
            <DialogTitle>{t('mcp.issueKeyTitle')}</DialogTitle>
          </DialogHeader>

          <div className="flex-1 space-y-4 overflow-y-auto px-6 py-4">
            {createdToken ? (
              <div className="space-y-4">
                <OneTimeSecret value={createdToken} />
                <div className="space-y-2 rounded-lg border border-border bg-muted/35 p-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-foreground">
                      {t('mcp.clientConfigTitle')}
                    </span>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => void copyClientConfig(createdToken)}
                    >
                      <Code className="size-3.5" />
                      {t('mcp.copyClientConfig')}
                    </Button>
                  </div>
                  <pre className="max-h-52 overflow-auto rounded-md border border-border bg-card p-3 font-mono text-xs text-foreground">
                    {buildClientConfig(createdToken)}
                  </pre>
                </div>
              </div>
            ) : (
              <>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div className="space-y-1.5 sm:col-span-2">
                    <Label className="text-xs font-medium">{t('mcp.keyName')}</Label>
                    <Input
                      value={keyName}
                      onChange={(e) => setKeyName(e.target.value)}
                      placeholder={t('mcp.keyNamePlaceholder')}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-xs font-medium">{t('mcp.ttlLabel')}</Label>
                    <NativeSelect value={ttlDays} onChange={(e) => setTtlDays(e.target.value)}>
                      <NativeSelectOption value="7">7 {t('mcp.days')}</NativeSelectOption>
                      <NativeSelectOption value="30">30 {t('mcp.days')}</NativeSelectOption>
                      <NativeSelectOption value="90">90 {t('mcp.days')}</NativeSelectOption>
                      <NativeSelectOption value="365">365 {t('mcp.days')}</NativeSelectOption>
                    </NativeSelect>
                  </div>
                </div>

                {/* Preset Scope Chips */}
                <div className="space-y-1.5">
                  <Label className="text-xs font-medium">{t('mcp.scopePresets')}</Label>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => applyPreset('readonly')}
                    >
                      {t('mcp.presetReadOnly')}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => applyPreset('ops')}
                    >
                      {t('mcp.presetOps')}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => applyPreset('full')}
                    >
                      {t('mcp.presetFull')}
                    </Button>
                  </div>
                </div>

                {/* Per-Tool Selection */}
                <div className="space-y-3">
                  <div className="space-y-1.5">
                    <div className="text-xs font-medium text-muted-foreground">
                      {t('mcp.readToolsGroup')} (
                      {readTools.filter((tl) => selectedTools.includes(tl.name)).length}/
                      {readTools.length})
                    </div>
                    <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                      {readTools.map((tool) => {
                        const checked = selectedTools.includes(tool.name);
                        return (
                          <label
                            key={tool.name}
                            className={cn(
                              'flex cursor-pointer items-start gap-2.5 rounded-md border p-2.5 transition-colors',
                              checked
                                ? 'border-primary/50 bg-primary/5'
                                : 'border-border bg-card hover:bg-muted/40',
                            )}
                          >
                            <input
                              type="checkbox"
                              className="mt-0.5 accent-primary"
                              checked={checked}
                              onChange={() => toggleTool(tool.name)}
                            />
                            <div className="min-w-0">
                              <div className="truncate font-mono text-xs font-medium text-foreground">
                                {tool.name}
                              </div>
                              <div className="line-clamp-2 text-[11px] text-muted-foreground">
                                {tool.description}
                              </div>
                            </div>
                          </label>
                        );
                      })}
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <div className="text-xs font-medium text-amber-600 dark:text-amber-400">
                      {t('mcp.writeToolsGroup')} (
                      {writeTools.filter((tl) => selectedTools.includes(tl.name)).length}/
                      {writeTools.length})
                    </div>
                    <div className="grid grid-cols-1 gap-1.5">
                      {writeTools.map((tool) => {
                        const checked = selectedTools.includes(tool.name);
                        return (
                          <label
                            key={tool.name}
                            className={cn(
                              'flex cursor-pointer items-start gap-2.5 rounded-md border p-2.5 transition-colors',
                              checked
                                ? 'border-amber-500/50 bg-amber-500/5'
                                : 'border-border bg-card hover:bg-muted/40',
                            )}
                          >
                            <input
                              type="checkbox"
                              className="mt-0.5 accent-amber-500"
                              checked={checked}
                              onChange={() => toggleTool(tool.name)}
                            />
                            <div className="min-w-0">
                              <div className="font-mono text-xs font-medium text-foreground">
                                {tool.name}
                              </div>
                              <div className="text-[11px] text-muted-foreground">
                                {tool.description}
                              </div>
                            </div>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </>
            )}
          </div>

          <DialogFooter className="border-t border-border px-6 py-3.5">
            <Button variant="outline" onClick={() => setModal(false)}>
              {t('common.close')}
            </Button>
            {!createdToken && <AsyncButton onClick={createKey}>{t('common.create')}</AsyncButton>}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
