import { useCallback, useState } from 'react';
import { ClockCounterClockwise, Key, PlugsConnected, Plus, Trash } from '@phosphor-icons/react';
import { toast } from 'sonner';
import { DialogPresence } from '@/components/ui/dialog';
import { AsyncButton } from '@/components/common/async-button';
import { CopyButton } from '@/components/common/copy-button';
import { LoadStatus } from '@/components/common/load-status';
import { RefreshButton } from '@/components/common/refresh-button';
import { StatusBadge } from '@/components/common/status-badge';
import { McpKeyDialog } from '@/components/mcp/key-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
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
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { api, errorMessage } from '@/lib/api';
import { getCachedResponse } from '@/lib/query-cache';
import { describeTool, mcpClientConfig, type McpData, type McpKey } from '@/lib/auth/mcp';
import { formatTimestamp } from '@/lib/format';

export function McpPage() {
  const { t } = useI18n();
  const [data, setData] = useState<McpData | undefined>(() =>
    getCachedResponse<McpData>('/mcp'),
  );
  const [modal, setModal] = useState(false);
  const [toggling, setToggling] = useState(false);
  const [togglingKeyId, setTogglingKeyId] = useState<number | null>(null);
  const load = useCallback(async (read: PollFetcher) => {
    setData(await read<McpData>('/mcp'));
  }, []);
  const { loading, loadError, refresh, refreshSilent } = usePolling(load, {
    trackProgress: true,
    delayMs: 0,
    pollMs: 30000,
    paused: modal || toggling || togglingKeyId !== null,
  });

  async function toggleMcp(enabled: boolean) {
    if (toggling) return;
    setToggling(true);
    try {
      await api.post('/mcp/toggle', { enabled });
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      await refreshSilent();
      setToggling(false);
    }
  }

  async function toggleKey(key: McpKey, enabled: boolean) {
    if (togglingKeyId !== null || key.expired) return;
    setTogglingKeyId(key.id);
    try {
      await api.put(`/mcp/keys/${key.id}`, { enabled });
      toast.success(t(enabled ? 'mcp.keyEnabled' : 'mcp.keyDisabled'));
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      await refreshSilent();
      setTogglingKeyId(null);
    }
  }

  const status = (
    <LoadStatus ready={!!data} error={loadError} refreshing={loading} onRefresh={refresh} />
  );
  if (!data) return status;
  const fullEndpoint = new URL(data.endpoint, window.location.origin).href;
  const unavailable = !!loadError || loading;
  return (
    <div className="space-y-grid">
      {status}
      <Card>
        <CardHeader className="flex-wrap gap-3">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2.5">
              <CardTitle className="flex items-center gap-2">
                <PlugsConnected className="size-4.5 text-primary" />
                {t('nav.mcp')}
              </CardTitle>
              <Badge variant={data.enabled ? 'success' : 'secondary'} dot>
                {data.enabled ? t('status.enabled') : t('status.disabled')}
              </Badge>
              {data.protocol_version && (
                <Badge variant="outline" className="font-mono text-xs">
                  MCP {data.protocol_version}
                </Badge>
              )}
            </div>
            <div className="truncate font-mono text-xs text-muted-foreground tabular-nums">
              {fullEndpoint}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <CopyButton variant="outline" text={fullEndpoint} showLabel />
            <CopyButton
              variant="outline"
              text={mcpClientConfig(fullEndpoint)}
              showLabel
              label={t('mcp.copyClientConfig')}
            />
            <div className="flex h-control items-center gap-2 rounded-md border border-border bg-muted/35 px-3">
              {toggling && <Spinner className="size-3.5 text-muted-foreground" />}
              <Switch
                aria-label={t('nav.mcp')}
                checked={data.enabled}
                disabled={toggling || unavailable}
                aria-busy={toggling || undefined}
                onCheckedChange={(v) => void toggleMcp(v)}
              />
            </div>
          </div>
        </CardHeader>
      </Card>

      <div className="grid grid-cols-1 gap-grid xl:grid-cols-12">
        <Card className="xl:col-span-7">
          <CardHeader>
            <CardTitle className="text-sm">
              <Key className="size-4 text-primary" />
              {t('mcp.accessKeys')}
            </CardTitle>
            <Button size="sm" disabled={unavailable} onClick={() => setModal(true)}>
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
                  <TableHead>{t('common.lastUsed')}</TableHead>
                  <TableHead>{t('common.expiresAt')}</TableHead>
                  <TableHead className="text-right">{t('common.actions')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.keys.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={6} className="py-8 text-center text-muted-foreground">
                      {t('common.empty')}
                    </TableCell>
                  </TableRow>
                ) : (
                  data.keys.map((k) => {
                    const allowed = data.tools.filter(
                      (tool) => k.tools.includes('*') || k.tools.includes(tool.name),
                    );
                    const writeCount = allowed.filter((tool) => tool.scope === 'write').length;
                    const readCount = allowed.length - writeCount;
                    return (
                      <TableRow key={k.id}>
                        <TableCell className="font-medium">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="max-w-44 truncate" title={k.name}>
                              {k.name}
                            </span>
                            {k.expired && (
                              <Badge variant="destructive">{t('common.expired')}</Badge>
                            )}
                          </div>
                        </TableCell>
                        <TableCell>
                          <div
                            title={allowed.map((tool) => describeTool(tool, t)).join('\n')}
                            className="flex flex-wrap items-center gap-1.5"
                          >
                            <Badge variant="outline" className="font-mono text-xs tabular-nums">
                              {readCount} {t('mcp.scopeRead')}
                            </Badge>
                            {writeCount > 0 && (
                              <Badge variant="warning" className="font-mono text-xs tabular-nums">
                                {writeCount} {t('mcp.scopeWrite')}
                              </Badge>
                            )}
                          </div>
                        </TableCell>
                        <TableCell>
                          <Switch
                            aria-label={k.name}
                            checked={k.enabled && !k.expired}
                            disabled={k.expired || unavailable || togglingKeyId !== null}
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
                            disabled={unavailable || togglingKeyId === k.id}
                            onClick={async () => {
                              try {
                                await api.delete(`/mcp/keys/${k.id}`);
                              } finally {
                                refresh();
                              }
                            }}
                          >
                            <Trash className="text-destructive" />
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
              {data.tools.length}
            </span>
          </CardHeader>
          <CardContent className="max-h-[420px] space-y-2 overflow-y-auto">
            {data.tools.map((tool) => (
              <div key={tool.name} className="rounded-md border border-border bg-muted/30 p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="break-all font-mono text-xs font-semibold tabular-nums">
                    {tool.name}
                  </span>
                  <Badge variant={tool.scope === 'write' ? 'warning' : 'outline'}>
                    {tool.scope === 'write' ? t('mcp.scopeWrite') : t('mcp.scopeRead')}
                  </Badge>
                </div>
                <p className="mt-1 text-xs text-subtle-foreground">{describeTool(tool, t)}</p>
              </div>
            ))}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-sm">
            <ClockCounterClockwise className="size-4 text-primary" />
            {t('mcp.callHistory')}
          </CardTitle>
          <RefreshButton loading={loading} onClick={refresh} />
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
              {data.history.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={6} className="py-8 text-center text-muted-foreground">
                    {t('mcp.emptyHistory')}
                  </TableCell>
                </TableRow>
              ) : (
                data.history.map((row) => (
                  <TableRow key={row.id}>
                    <TableCell className="font-mono text-xs text-muted-foreground tabular-nums">
                      {formatTimestamp(row.created_at)}
                    </TableCell>
                    <TableCell className="max-w-52">
                      <div className="truncate font-medium" title={row.key_name}>
                        {row.key_name}
                      </div>
                      <div className="truncate text-xs text-muted-foreground">{row.actor}</div>
                    </TableCell>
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

      <DialogPresence>
        {modal && (
          <McpKeyDialog
            tools={data.tools}
            endpoint={fullEndpoint}
            onClose={() => setModal(false)}
            onChange={refresh}
          />
        )}
      </DialogPresence>
    </div>
  );
}
