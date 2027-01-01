import { Plus, Trash } from '@phosphor-icons/react';
import { toast } from 'sonner';
import { AsyncButton } from '@/components/common/async-button';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { formatTimestamp } from '@/lib/format';
import type { FirewallTabProps } from './use-firewall-tab';
import { Badge } from '@/components/ui/badge';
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
import type { FirewallData } from './use-firewall';
import { useRuleList } from './use-rule-list';

export function PortRules({
  data,
  disabled,
  change,
  onAdd,
}: Pick<FirewallTabProps, 'disabled' | 'change'> & { data: FirewallData; onAdd: () => void }) {
  const { t } = useI18n();
  const canEdit = data.editable && !disabled;
  const list = useRuleList('firewall.ports', data.managed_rules, (r) =>
    [
      r.port + '/' + r.protocol,
      r.source,
      r.comment,
      r.backend,
      r.action,
      t(r.action === 'allow' ? 'fw.allow' : 'fw.deny'),
      r.verified ? '' : t('fw.unverified'),
    ].join(' '),
  );
  return (
    <Card>
      <CardHeader className="flex-wrap">
        <CardTitle className="text-sm">
          {t('fw.managedRules')}
          <span className="text-xs text-muted-foreground tabular-nums">{list.total}</span>
        </CardTitle>
        {list.search}
      </CardHeader>
      <CardContent className="p-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('fw.portProtocol')}</TableHead>
              <TableHead>{t('fw.policy')}</TableHead>
              <TableHead>{t('fw.source')}</TableHead>
              <TableHead>{t('fw.comment')}</TableHead>
              <TableHead>{t('logs.time')}</TableHead>
              <TableHead className="text-right">{t('common.actions')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {list.rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={6} className="py-10 text-center text-muted-foreground">
                  <div className="space-y-2">
                    <p>
                      {t(
                        data.managed_rules.length
                          ? 'fw.noMatch'
                          : canEdit
                            ? 'fw.emptyManaged'
                            : 'fw.emptyReadOnly',
                      )}
                    </p>
                    {canEdit && data.managed_rules.length === 0 && (
                      <Button variant="outline" size="sm" onClick={onAdd}>
                        <Plus weight="bold" />
                        {t('fw.addRule')}
                      </Button>
                    )}
                  </div>
                </TableCell>
              </TableRow>
            ) : (
              list.rows.map((r) => (
                <TableRow key={r.id}>
                  <TableCell className="font-medium tabular-nums">
                    {r.port}
                    <span className="ml-1.5 text-xs text-muted-foreground uppercase">
                      /{r.protocol}
                    </span>
                  </TableCell>
                  <TableCell>
                    <Badge variant={r.action === 'allow' ? 'success' : 'destructive'} dot>
                      {r.action === 'allow' ? t('fw.allow') : t('fw.deny')}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-xs tabular-nums">
                    {r.source === '0.0.0.0/0' ? t('fw.anySource') : r.source}
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span>{r.comment || '—'}</span>
                      {r.backend && (
                        <Badge variant="outline" className="font-mono text-xs">
                          {r.backend}
                        </Badge>
                      )}
                      {!r.verified && <Badge variant="warning">{t('fw.unverified')}</Badge>}
                    </div>
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground tabular-nums">
                    {formatTimestamp(r.created_at)}
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="inline-flex items-center justify-end gap-1.5">
                      {r.restorable && (
                        <AsyncButton
                          variant="outline"
                          size="sm"
                          disabled={!canEdit}
                          confirm={{
                            title: t('fw.restoreTitle', { port: r.port + '/' + r.protocol }),
                            description: t('fw.restoreHint', {
                              source: r.source,
                              action: t(r.action === 'allow' ? 'fw.allow' : 'fw.deny'),
                            }),
                            confirmText: t('fw.restore'),
                            destructive: r.action === 'deny',
                          }}
                          onClick={() =>
                            change(async () => {
                              await api.post('/firewall/rules/' + r.id + '/restore', {});
                              toast.success(t('common.ruleRestored'));
                            })
                          }
                        >
                          {t('fw.restore')}
                        </AsyncButton>
                      )}
                      <AsyncButton
                        variant="ghost"
                        size="icon-sm"
                        disabled={
                          disabled || (r.verified ? !canEdit : !data?.can_forget || !r.forgettable)
                        }
                        aria-label={t(r.verified ? 'common.delete' : 'fw.forget')}
                        title={t(r.verified ? 'common.delete' : 'fw.forget')}
                        confirm={{
                          title: r.verified
                            ? t('fw.deleteRuleTitle', { port: `${r.port}/${r.protocol}` })
                            : t('fw.forget'),
                          description: t(r.verified ? 'fw.deleteRuleDesc' : 'fw.forgetHint'),
                          confirmText: t(r.verified ? 'common.delete' : 'fw.forget'),
                          destructive: true,
                        }}
                        onClick={() =>
                          change(async () => {
                            await api.delete(
                              `/firewall/rules/${r.id}${r.verified ? '' : '/record'}`,
                            );
                            toast.success(t(r.verified ? 'fw.ruleDeleted' : 'fw.forgot'));
                          })
                        }
                      >
                        <Trash className="text-destructive" />
                      </AsyncButton>
                    </div>
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
        {list.pager}
      </CardContent>
    </Card>
  );
}
