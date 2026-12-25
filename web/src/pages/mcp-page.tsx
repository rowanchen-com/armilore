import { useCallback, useEffect, useState } from 'react';
import { KeyRound, Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/async-button';
import { CopyButton } from '@/components/copy-button';
import { OneTimeSecret } from '@/components/one-time-secret';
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
import { formatTimestamp } from '@/lib/format';

interface McpKey {
  id: number;
  name: string;
  tools: string[];
  enabled: boolean;
  expires_at: number;
  created_at: number;
}

interface McpData {
  enabled: boolean;
  endpoint: string;
  tools: { name: string; scope: string; description: string }[];
  keys: McpKey[];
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
  const { t } = useI18n();
  const [data, setData] = useState<McpData | null>(null);
  const [modal, setModal] = useState(false);
  const [keyName, setKeyName] = useState('');
  const [createdToken, setCreatedToken] = useState<string | null>(null);
  const [toggling, setToggling] = useState(false);

  const load = useCallback(
    () =>
      api
        .get<McpData>('/mcp')
        .then(setData)
        .catch((err: unknown) => {
          toast.error(errorMessage(err));
        }),
    [],
  );

  useEffect(() => {
    void load();
  }, [load]);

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
    if (!keyName.trim()) return;
    try {
      const res = await api.post<{ id: number; token: string }>('/mcp/keys', {
        name: keyName.trim(),
        tools: (data?.tools || []).filter((tl) => tl.scope === 'read').map((tl) => tl.name),
        ttl_days: 90,
      });
      setCreatedToken(res.token);
      setKeyName('');
      await load();
    } catch (err) {
      toast.error(errorMessage(err));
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

  return (
    <div className="space-y-grid">
      {/* Status Banner */}
      <Card>
        <CardHeader className="flex-wrap">
          <div>
            <CardTitle>{t('nav.mcp')}</CardTitle>
            <div className="mt-1 font-mono text-xs text-muted-foreground tabular-nums">
              {fullEndpoint}
            </div>
          </div>
          <div className="flex items-center gap-3">
            <CopyButton variant="outline" size="sm" text={fullEndpoint} showLabel />
            {toggling && <Spinner className="size-3.5 text-muted-foreground" />}
            <Switch
              checked={!!data?.enabled}
              disabled={toggling}
              aria-busy={toggling || undefined}
              onCheckedChange={(v) => void toggleMcp(v)}
            />
          </div>
        </CardHeader>
      </Card>

      {/* Keys + Tools */}
      <div className="grid grid-cols-1 gap-grid xl:grid-cols-12">
        <Card className="xl:col-span-7">
          <CardHeader>
            <CardTitle>
              <KeyRound className="size-4 text-primary" />
              {t('mcp.accessKeys')}
            </CardTitle>
            <Button size="sm" onClick={() => setModal(true)}>
              <Plus />
              {t('mcp.issueKey')}
            </Button>
          </CardHeader>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('common.name')}</TableHead>
                  <TableHead>{t('mcp.toolCount')}</TableHead>
                  <TableHead>{t('mcp.expiresAt')}</TableHead>
                  <TableHead className="text-right">{t('common.actions')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(data?.keys || []).length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={4} className="py-8 text-center text-muted-foreground">
                      {t('common.empty')}
                    </TableCell>
                  </TableRow>
                ) : (
                  (data?.keys || []).map((k) => (
                    <TableRow key={k.id}>
                      <TableCell className="font-medium">{k.name}</TableCell>
                      <TableCell className="font-mono tabular-nums">{k.tools.length}</TableCell>
                      <TableCell className="font-mono tabular-nums">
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
                  ))
                )}
              </TableBody>
            </Table>
          </CardContent>
        </Card>

        <Card className="xl:col-span-5">
          <CardHeader>
            <CardTitle>{t('mcp.registeredTools')}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2.5">
            {(data?.tools || []).map((tool) => (
              <div key={tool.name} className="rounded-md border bg-muted p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-sm font-semibold tabular-nums">{tool.name}</span>
                  <Badge variant={tool.scope === 'write' ? 'warning' : 'default'}>
                    {tool.scope}
                  </Badge>
                </div>
                <p className="mt-1 text-xs text-subtle-foreground">{tool.description}</p>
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
            <DialogTitle>{t('mcp.issueKeyTitle')}</DialogTitle>
          </DialogHeader>
          {createdToken ? (
            <OneTimeSecret value={createdToken} />
          ) : (
            <Input
              value={keyName}
              onChange={(e) => setKeyName(e.target.value)}
              placeholder={t('mcp.keyNamePlaceholder')}
            />
          )}
          <DialogFooter>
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
