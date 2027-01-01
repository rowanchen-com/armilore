import { DialogPresence } from '@/components/ui/dialog';
import { getCachedResponse } from '@/lib/query-cache';
import { useCallback, useState } from 'react';
import { Key, PencilSimple, Plus, Trash } from '@phosphor-icons/react';

import { AsyncButton } from '@/components/common/async-button';
import { LoadStatus } from '@/components/common/load-status';
import { RefreshButton } from '@/components/common/refresh-button';
import { SearchField } from '@/components/common/search-field';
import { TablePagination } from '@/components/common/table-pagination';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useI18n } from '@/hooks/use-i18n';
import { usePageSize } from '@/hooks/use-table-page';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { api } from '@/lib/api';
import { TOKEN_SCOPES, type ApiToken } from '@/lib/auth/tokens';
import { formatTimestamp } from '@/lib/format';
import { TokenDialog } from './token-dialog';

export function TokensSettingsTab() {
  const { t } = useI18n();
  const [tokens, setTokens] = useState<ApiToken[] | undefined>(() =>
    getCachedResponse<ApiToken[]>('/tokens'),
  );
  const [editor, setEditor] = useState<ApiToken | null>();
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = usePageSize('settings.tokens');
  const load = useCallback(async (read: PollFetcher) => {
    setTokens(await read<ApiToken[]>('/tokens'));
  }, []);
  const { loading, loadError, refresh } = usePolling(load, {
    pollMs: 60000,
    delayMs: 0,
    paused: editor !== undefined,
  });
  const filter = query.trim().toLowerCase();
  const rows = (tokens ?? []).filter(
    (row) =>
      !filter ||
      [row.name, row.owner, row.last_used_ip, ...row.allowed_ips].some((v) =>
        v.toLowerCase().includes(filter),
      ),
  );
  const current = Math.min(page, Math.max(1, Math.ceil(rows.length / pageSize)));
  const start = (current - 1) * pageSize;
  const unavailable = !!loadError || !tokens;

  return (
    <>
      <Card>
        <CardHeader className="flex-wrap">
          <CardTitle>
            <Key className="size-4 text-primary" />
            {t('set.tokens')}
          </CardTitle>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <SearchField
              size="sm"
              label={t('set.tokenSearch')}
              className="w-full sm:w-52"
              value={query}
              onChange={(value) => {
                setQuery(value);
                setPage(1);
              }}
            />
            <RefreshButton loading={loading} onClick={refresh} />
            <Button size="sm" disabled={unavailable} onClick={() => setEditor(null)}>
              <Plus weight="bold" />
              {t('set.issueToken')}
            </Button>
          </div>
        </CardHeader>
        <CardContent className="p-0">
          <LoadStatus ready={!!tokens} error={loadError} refreshing={loading} onRefresh={refresh} />
          {tokens && (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('common.name')}</TableHead>
                  <TableHead>{t('set.tokenScope')}</TableHead>
                  <TableHead>{t('common.status')}</TableHead>
                  <TableHead>{t('set.tokenIps')}</TableHead>
                  <TableHead>{t('common.lastUsed')}</TableHead>
                  <TableHead>{t('common.expiresAt')}</TableHead>
                  <TableHead className="text-right">{t('common.actions')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {!rows.length && !loadError && (
                  <TableRow>
                    <TableCell colSpan={7} className="py-8 text-center text-muted-foreground">
                      {t('common.empty')}
                    </TableCell>
                  </TableRow>
                )}
                {rows.slice(start, start + pageSize).map((token) => (
                  <TableRow key={token.id}>
                    <TableCell className="max-w-52">
                      <div className="truncate font-medium" title={token.name}>
                        {token.name}
                      </div>
                      <div
                        className="mt-0.5 truncate text-xs text-muted-foreground"
                        title={t('common.created') + ' ' + formatTimestamp(token.created_at)}
                      >
                        #{token.id} · {token.owner}
                      </div>
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      {t(TOKEN_SCOPES[token.scope])}
                    </TableCell>
                    <TableCell>
                      <Badge
                        variant={
                          token.expired ? 'destructive' : token.enabled ? 'success' : 'secondary'
                        }
                        dot
                      >
                        {t(
                          token.expired
                            ? 'common.expired'
                            : token.enabled
                              ? 'common.enabled'
                              : 'common.disabled',
                        )}
                      </Badge>
                    </TableCell>
                    <TableCell className="max-w-48 truncate" title={token.allowed_ips.join('\n')}>
                      {token.allowed_ips.length ? token.allowed_ips[0] : t('set.anyIp')}
                      {token.allowed_ips.length > 1 && (
                        <span className="ml-1 text-xs text-muted-foreground">
                          +{token.allowed_ips.length - 1}
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="whitespace-nowrap tabular-nums">
                      {formatTimestamp(token.last_used_at)}
                      {token.last_used_ip && (
                        <div
                          className="max-w-52 truncate text-xs text-muted-foreground"
                          title={token.last_used_ip}
                        >
                          {token.last_used_ip}
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="whitespace-nowrap tabular-nums">
                      {token.expires_at ? formatTimestamp(token.expires_at) : t('set.noExpiry')}
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center justify-end gap-1">
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label={t('common.edit') + ' ' + token.name}
                          title={t('common.edit')}
                          disabled={unavailable}
                          onClick={() => setEditor(token)}
                        >
                          <PencilSimple />
                        </Button>
                        <AsyncButton
                          variant="ghost"
                          size="icon-sm"
                          aria-label={t('common.delete') + ' ' + token.name}
                          title={t('common.delete')}
                          disabled={unavailable}
                          confirm={{
                            title: t('set.tokenDeleteTitle', { name: token.name }),
                            description: t('set.tokenDeleteDesc'),
                            confirmText: t('common.delete'),
                            destructive: true,
                          }}
                          onClick={async () => {
                            try {
                              await api.delete(`/tokens/${token.id}`);
                            } finally {
                              refresh();
                            }
                          }}
                        >
                          <Trash className="text-destructive" />
                        </AsyncButton>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          {rows.length > 20 && (
            <TablePagination
              page={current}
              pageSize={pageSize}
              onPageChange={setPage}
              onPageSizeChange={setPageSize}
              total={rows.length}
            />
          )}
        </CardContent>
      </Card>
      <DialogPresence>
        {editor !== undefined && (
          <TokenDialog token={editor} onClose={() => setEditor(undefined)} onChange={refresh} />
        )}
      </DialogPresence>
    </>
  );
}
