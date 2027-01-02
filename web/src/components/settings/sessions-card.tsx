import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { AsyncButton } from '@/components/common/async-button';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import { formatTimestamp } from '@/lib/format';

type Session = {
  id: string;
  current: boolean;
  created_at: number;
  expires_at: number;
  client_ip: string;
};
const endpoint = '/auth/sessions';
export function SessionsCard() {
  const { t } = useI18n();
  const [rows, setRows] = useState<Session[]>([]);
  const [revision, reload] = useState(0);
  useEffect(() => {
    let active = true;
    api
      .get<Session[]>(endpoint)
      .then((result) => {
        if (active) setRows(result);
      })
      .catch((e) => {
        if (active) toast.error(errorMessage(e));
      });
    return () => {
      active = false;
    };
  }, [revision]);
  async function revoke(id: string) {
    await api.post(endpoint, { id });
    setRows((current) => current.filter((r) => r.current || (id !== 'all' && r.id !== id)));
    reload((n) => n + 1);
    toast.success(t('common.changesSaved'));
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('set.sessions')}</CardTitle>
        <Button size="sm" variant="outline" onClick={() => reload((v) => v + 1)}>
          {t('common.refresh')}
        </Button>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <ul className="max-h-96 divide-y overflow-auto">
          {rows.map((row) => (
            <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
              <div className="min-w-0 space-y-1">
                <code className="break-all">{row.client_ip}</code>
                <p className="text-xs text-muted-foreground">
                  {formatTimestamp(row.created_at)} · {t('common.expiresAt')}{' '}
                  {formatTimestamp(row.expires_at)}
                </p>
              </div>
              {row.current ? (
                <Badge variant="secondary">{t('set.thisSession')}</Badge>
              ) : (
                <AsyncButton
                  size="sm"
                  variant="outline"
                  confirm={{
                    title: t('sysx.disconnect'),
                    description: row.client_ip,
                    destructive: true,
                  }}
                  onClick={() => revoke(row.id)}
                >
                  {t('sysx.disconnect')}
                </AsyncButton>
              )}
            </li>
          ))}
        </ul>
        <AsyncButton
          variant="outline"
          disabled={!rows.some((r) => !r.current)}
          confirm={{ title: t('set.endOthers'), destructive: true }}
          onClick={() => revoke('all')}
        >
          {t('set.endOthers')}
        </AsyncButton>
      </CardContent>
    </Card>
  );
}
