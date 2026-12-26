import { useCallback, useEffect, useState } from 'react';
import { Key, Plus, Trash } from '@phosphor-icons/react';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/async-button';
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
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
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

interface ApiToken {
  id: number;
  owner: string | null;
  name: string;
  scope: string;
  created_at: number;
}

export function TokensSettingsTab() {
  const { t } = useI18n();
  const [tokens, setTokens] = useState<ApiToken[]>([]);
  const [newTokenOpen, setNewTokenOpen] = useState(false);
  const [tName, setTName] = useState('');
  const [tScope, setTScope] = useState('read');
  const [rawToken, setRawToken] = useState<string | null>(null);

  const loadTokens = useCallback(
    () =>
      api
        .get<ApiToken[]>('/tokens')
        .then((res) => setTokens(res || []))
        .catch((err: unknown) => toast.error(errorMessage(err))),
    [],
  );

  useEffect(() => {
    void loadTokens();
  }, [loadTokens]);

  async function createToken() {
    try {
      const res = await api.post<{ token: string }>('/tokens', { name: tName, scope: tScope });
      setRawToken(res.token);
      setTName('');
      await loadTokens();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  async function deleteToken(token: ApiToken) {
    try {
      await api.delete(`/tokens/${token.id}`);
      await loadTokens();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>
            <Key className="size-4 text-primary" />
            {t('set.tokens')}
          </CardTitle>
          <Button size="sm" onClick={() => setNewTokenOpen(true)}>
            <Plus weight="bold" />
            {t('set.issueToken')}
          </Button>
        </CardHeader>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('common.name')}</TableHead>
                <TableHead>{t('set.tokenScope')}</TableHead>
                <TableHead>{t('common.created')}</TableHead>
                <TableHead className="text-right">{t('common.actions')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {tokens.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={4} className="py-8 text-center text-muted-foreground">
                    {t('common.empty')}
                  </TableCell>
                </TableRow>
              ) : (
                tokens.map((tk) => (
                  <TableRow key={tk.id}>
                    <TableCell className="font-medium">
                      <div className="flex flex-wrap items-center gap-2">
                        <span>{tk.name}</span>
                        <Badge
                          variant={tk.owner ? 'outline' : 'warning'}
                          className="font-normal text-[11px]"
                        >
                          {tk.owner || t('set.ownerUnknown')}
                        </Badge>
                      </div>
                    </TableCell>
                    <TableCell>
                      <Badge variant="secondary">{tk.scope}</Badge>
                    </TableCell>
                    <TableCell className="font-mono tabular-nums">
                      {formatTimestamp(tk.created_at)}
                    </TableCell>
                    <TableCell className="text-right">
                      <AsyncButton
                        variant="ghost"
                        size="icon-sm"
                        aria-label={t('common.delete')}
                        title={t('common.delete')}
                        confirm={{
                          title: t('set.tokenDeleteTitle', { name: tk.name }),
                          description: t('set.tokenDeleteDesc'),
                          confirmText: t('common.delete'),
                          destructive: true,
                        }}
                        onClick={() => deleteToken(tk)}
                      >
                        <Trash className="text-destructive" />
                      </AsyncButton>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Dialog
        open={newTokenOpen}
        onOpenChange={(o) => {
          setNewTokenOpen(o);
          if (!o) setRawToken(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('set.issueTokenTitle')}</DialogTitle>
          </DialogHeader>
          {rawToken ? (
            <OneTimeSecret value={rawToken} />
          ) : (
            <div className="space-y-3">
              <Input
                value={tName}
                onChange={(e) => setTName(e.target.value)}
                placeholder={t('set.tokenName')}
              />
              <NativeSelect value={tScope} onChange={(e) => setTScope(e.target.value)}>
                <NativeSelectOption value="read">{t('set.scopeRead')}</NativeSelectOption>
                <NativeSelectOption value="admin">{t('set.scopeAdmin')}</NativeSelectOption>
              </NativeSelect>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setNewTokenOpen(false)}>
              {t('common.close')}
            </Button>
            {!rawToken && <AsyncButton onClick={createToken}>{t('common.create')}</AsyncButton>}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
