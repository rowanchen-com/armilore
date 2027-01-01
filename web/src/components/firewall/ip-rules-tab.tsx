import { useRef, useState } from 'react';
import { Plus, Trash } from '@phosphor-icons/react';
import { toast } from 'sonner';
import { AsyncButton } from '@/components/common/async-button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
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
import { api } from '@/lib/api';
import { useFirewallTab, type FirewallTabProps } from './use-firewall-tab';
import { useRuleList } from './use-rule-list';

interface IpRuleRow {
  id: number;
  address: string;
  action: string;
  comment: string;
  backend: string;
}

export function IpRulesTab({ backend, disabled, revision, change }: FirewallTabProps) {
  const { t } = useI18n();
  const addButton = useRef<HTMLButtonElement>(null);
  const {
    data = [],
    loading,
    loadError,
    refresh,
  } = useFirewallTab<IpRuleRow[]>('/firewall/ip-rules', revision);
  const list = useRuleList('firewall.ip', data, (r) =>
    [
      r.address,
      r.action,
      t(r.action === 'allow' ? 'fw.allow' : 'fw.deny'),
      r.comment,
      r.backend,
    ].join(' '),
  );
  const locked = disabled || loading || !!loadError;
  const [address, setAddress] = useState('');
  const [action, setAction] = useState<'deny' | 'allow'>('deny');
  const [comment, setComment] = useState('');
  async function add() {
    await change(async () => {
      await api.post('/firewall/ip-rules', {
        address: address.trim(),
        action,
        comment: comment.trim(),
      });
      toast.success(t('fw.ruleCreated'));
      setAddress('');
      setComment('');
    });
  }

  return (
    <Card>
      <CardHeader className="flex-wrap">
        <CardTitle className="text-sm">{t('fwx.tabIpRules')}</CardTitle>
        {list.search}
      </CardHeader>
      <CardContent className="space-y-4">
        {loadError && (
          <Alert variant="destructive">
            <AlertDescription className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 flex-1 break-words">{loadError}</span>
              <Button size="sm" variant="outline" disabled={loading} onClick={refresh}>
                {t('common.refresh')}
              </Button>
            </AlertDescription>
          </Alert>
        )}
        <form
          className="grid grid-cols-1 gap-2 sm:grid-cols-4"
          onSubmit={(event) => {
            event.preventDefault();
            addButton.current?.click();
          }}
        >
          <Input
            className="font-mono"
            aria-label={t('fwx.ipCidr')}
            placeholder={t('fwx.ipCidr')}
            value={address}
            disabled={locked}
            onChange={(e) => setAddress(e.target.value)}
          />
          <NativeSelect
            aria-label={t('fw.policy')}
            value={action}
            disabled={locked}
            onChange={(e) => setAction(e.target.value as 'deny' | 'allow')}
          >
            <NativeSelectOption value="deny">{t('fw.deny')}</NativeSelectOption>
            <NativeSelectOption value="allow">{t('fw.allow')}</NativeSelectOption>
          </NativeSelect>
          <Input
            aria-label={t('fw.comment')}
            placeholder={t('fw.comment')}
            value={comment}
            maxLength={120}
            disabled={locked}
            onChange={(e) => setComment(e.target.value)}
          />
          <AsyncButton ref={addButton} disabled={locked || !address.trim()} onClick={add}>
            <Plus weight="bold" />
            {t('fwx.addIpRule')}
          </AsyncButton>
        </form>
        <div className="overflow-hidden rounded-md border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('fwx.ipCidr')}</TableHead>
                <TableHead>{t('fw.policy')}</TableHead>
                <TableHead>{t('fw.comment')}</TableHead>
                <TableHead className="text-right">{t('common.actions')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {loadError ? (
                <TableRow>
                  <TableCell colSpan={4} className="py-8 text-center text-destructive">
                    {loadError}
                  </TableCell>
                </TableRow>
              ) : loading ? (
                <TableRow>
                  <TableCell colSpan={4} className="py-8 text-center text-muted-foreground">
                    {t('common.loading')}
                  </TableCell>
                </TableRow>
              ) : list.rows.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={4} className="py-8 text-center text-muted-foreground">
                    {t(data.length ? 'fw.noMatch' : 'common.empty')}
                  </TableCell>
                </TableRow>
              ) : (
                list.rows.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell className="font-mono">{r.address}</TableCell>
                    <TableCell>
                      <Badge variant={r.action === 'allow' ? 'success' : 'destructive'} dot>
                        {r.action === 'allow' ? t('fw.allow') : t('fw.deny')}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground">
                      {r.comment || '—'} <Badge variant="outline">{r.backend}</Badge>
                    </TableCell>
                    <TableCell className="text-right">
                      <AsyncButton
                        size="icon-sm"
                        variant="ghost"
                        disabled={locked || r.backend !== backend}
                        aria-label={t('fw.removeRule', { target: r.address })}
                        confirm={{
                          title: t('fw.removeRule', { target: r.address }),
                          description:
                            t(r.action === 'allow' ? 'fw.allow' : 'fw.deny') + ' · ' + r.address,
                          destructive: true,
                          confirmText: t('common.delete'),
                        }}
                        onClick={() =>
                          change(async () => {
                            await api.delete(`/firewall/ip-rules/${r.id}`);
                            toast.success(t('fw.ruleDeleted'));
                          })
                        }
                      >
                        <Trash className="text-destructive" />
                      </AsyncButton>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
          {list.pager}
        </div>
      </CardContent>
    </Card>
  );
}
