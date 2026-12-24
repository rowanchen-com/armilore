import { useCallback, useEffect, useState } from 'react';
import { Copy, KeyRound, Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { formatTimestamp } from '@/lib/format';
import { useTheme } from '@/contexts/ThemeContext';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Badge } from '@/components/ui/badge';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

interface McpData {
  enabled: boolean;
  endpoint: string;
  tools: { name: string; scope: string; description: string }[];
  keys: {
    id: number;
    name: string;
    tools: string[];
    enabled: boolean;
    expires_at: number;
    created_at: number;
  }[];
  history: {
    id: number;
    key_name: string;
    tool: string;
    status: string;
    duration_ms: number;
    created_at: number;
  }[];
}

export function McpPage() {
  const { t } = useTheme();
  const [data, setData] = useState<McpData | null>(null);
  const [modal, setModal] = useState(false);
  const [keyName, setKeyName] = useState('');
  const [createdToken, setCreatedToken] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await api.get<McpData>('/mcp'));
    } catch (err) {
      toast.error(String(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function toggleMcp(enabled: boolean) {
    await api.post('/mcp/toggle', { enabled });
    void load();
  }

  async function createKey() {
    if (!keyName.trim()) return;
    const res = await api.post<{ id: number; token: string }>('/mcp/keys', {
      name: keyName.trim(),
      tools: (data?.tools || []).filter((tl) => tl.scope === 'read').map((tl) => tl.name),
      ttl_days: 90,
    });
    setCreatedToken(res.token);
    setKeyName('');
    void load();
  }

  const fullEndpoint = `${window.location.origin}${data?.endpoint || ''}`;

  return (
    <div className="space-y-[var(--ar-grid-gap)]">
      {/* Status Banner */}
      <Card>
        <CardHeader className="flex-wrap">
          <div>
            <CardTitle>
              <span className="ar-title-mark" />
              {t('nav.mcp')}
            </CardTitle>
            <div className="font-mono-num mt-1 text-[12px] text-[var(--ar-text-muted)]">
              {fullEndpoint}
            </div>
          </div>
          <div className="flex items-center gap-3">
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                navigator.clipboard?.writeText(fullEndpoint);
                toast.success(t('common.copied'));
              }}
            >
              <Copy className="h-3.5 w-3.5" />
              {t('common.copy')}
            </Button>
            <Switch checked={!!data?.enabled} onCheckedChange={(v) => void toggleMcp(v)} />
          </div>
        </CardHeader>
      </Card>

      {/* Keys + Tools */}
      <div className="grid grid-cols-1 gap-[var(--ar-grid-gap)] xl:grid-cols-12">
        <Card className="xl:col-span-7">
          <CardHeader>
            <CardTitle>
              <span className="ar-title-mark" />
              <KeyRound className="h-4 w-4 text-[var(--ar-accent)]" />
              MCP 访问密钥
            </CardTitle>
            <Button size="sm" onClick={() => setModal(true)}>
              <Plus className="h-4 w-4" />
              签发密钥
            </Button>
          </CardHeader>
          <CardContent className="p-0">
            <div className="ar-table-wrap">
              <table className="ar-table">
                <thead>
                  <tr>
                    <th>{t('common.name')}</th>
                    <th>授权工具数</th>
                    <th>过期时间</th>
                    <th className="text-right">{t('common.actions')}</th>
                  </tr>
                </thead>
                <tbody>
                  {(data?.keys || []).length === 0 ? (
                    <tr>
                      <td colSpan={4} className="py-8 text-center text-[var(--ar-text-muted)]">
                        {t('common.empty')}
                      </td>
                    </tr>
                  ) : (
                    (data?.keys || []).map((k) => (
                      <tr key={k.id}>
                        <td className="font-medium">{k.name}</td>
                        <td className="font-mono-num">{k.tools.length}</td>
                        <td className="font-mono-num">{formatTimestamp(k.expires_at)}</td>
                        <td className="text-right">
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            onClick={async () => {
                              await api.delete(`/mcp/keys/${k.id}`);
                              void load();
                            }}
                          >
                            <Trash2 className="h-4 w-4 text-[var(--ar-danger)]" />
                          </Button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>

        <Card className="xl:col-span-5">
          <CardHeader>
            <CardTitle>
              <span className="ar-title-mark" />
              已注册 MCP 工具
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2.5">
            {(data?.tools || []).map((tool) => (
              <div
                key={tool.name}
                className="rounded-[var(--ar-radius-sm)] border border-[var(--ar-border)] bg-[var(--ar-surface-subtle)] p-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono-num text-[13px] font-semibold">{tool.name}</span>
                  <Badge variant={tool.scope === 'write' ? 'warning' : 'default'}>
                    {tool.scope}
                  </Badge>
                </div>
                <p className="mt-1 text-[12px] text-[var(--ar-text-secondary)]">
                  {tool.description}
                </p>
              </div>
            ))}
          </CardContent>
        </Card>
      </div>

      {/* Create Key Dialog */}
      <Dialog
        open={modal}
        onOpenChange={(o) => {
          setModal(o);
          if (!o) setCreatedToken(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>签发 MCP 访问密钥</DialogTitle>
          </DialogHeader>
          {createdToken ? (
            <div className="space-y-3">
              <div className="rounded-[var(--ar-radius-sm)] border border-[var(--ar-ok)]/40 bg-[var(--ar-ok-soft)] p-3 font-mono-num text-[13px] break-all">
                {createdToken}
              </div>
              <Button
                variant="outline"
                onClick={() => {
                  navigator.clipboard?.writeText(createdToken);
                  toast.success(t('common.copied'));
                }}
              >
                <Copy className="h-4 w-4" />
                {t('common.copy')}
              </Button>
            </div>
          ) : (
            <Input
              value={keyName}
              onChange={(e) => setKeyName(e.target.value)}
              placeholder="例如：Claude Desktop / Codex Agent"
            />
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setModal(false)}>
              {t('common.close')}
            </Button>
            {!createdToken && <Button onClick={createKey}>{t('common.create')}</Button>}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
