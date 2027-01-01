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

interface ForwardRow {
  id: number;
  protocol: string;
  src_port: number;
  target_ip: string;
  target_port: number;
  comment: string;
  backend: string;
}

export function ForwardsTab({ backend, disabled, revision, change }: FirewallTabProps) {
  const { t } = useI18n();
  const addButton = useRef<HTMLButtonElement>(null);
  const {
    data = [],
    loading,
    loadError,
    refresh,
  } = useFirewallTab<ForwardRow[]>('/firewall/forwards', revision);
  const list = useRuleList('firewall.forwarding', data, (r) =>
    [r.src_port + '/' + r.protocol, r.target_ip + ':' + r.target_port, r.comment, r.backend].join(
      ' ',
    ),
  );
  const locked = disabled || loading || !!loadError;
  const [protocol, setProtocol] = useState<'tcp' | 'udp'>('tcp');
  const [srcPort, setSrcPort] = useState('');
  const [targetIp, setTargetIp] = useState('');
  const [targetPort, setTargetPort] = useState('');
  const [comment, setComment] = useState('');
  async function add() {
    await change(async () => {
      await api.post('/firewall/forwards', {
        protocol,
        src_port: Number(srcPort),
        target_ip: targetIp.trim(),
        target_port: Number(targetPort),
        comment: comment.trim(),
      });
      toast.success(t('fw.ruleCreated'));
      setSrcPort('');
      setTargetIp('');
      setTargetPort('');
      setComment('');
    });
  }

  return (
    <Card>
      <CardHeader className="flex-wrap">
        <CardTitle className="text-sm">{t('fwx.tabForwards')}</CardTitle>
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
          className="grid grid-cols-1 gap-2 sm:grid-cols-6"
          onSubmit={(event) => {
            event.preventDefault();
            addButton.current?.click();
          }}
        >
          <NativeSelect
            aria-label={t('common.protocol')}
            value={protocol}
            disabled={locked}
            onChange={(e) => setProtocol(e.target.value as 'tcp' | 'udp')}
          >
            <NativeSelectOption value="tcp">TCP</NativeSelectOption>
            <NativeSelectOption value="udp">UDP</NativeSelectOption>
          </NativeSelect>
          <Input
            className="font-mono"
            type="number"
            min={1}
            max={65535}
            aria-label={t('fwx.listenPort')}
            placeholder={t('fwx.listenPort')}
            value={srcPort}
            disabled={locked}
            onChange={(e) => setSrcPort(e.target.value)}
          />
          <Input
            className="font-mono"
            aria-label={t('fwx.targetHost')}
            placeholder={t('fwx.targetHost')}
            value={targetIp}
            disabled={locked}
            onChange={(e) => setTargetIp(e.target.value)}
          />
          <Input
            className="font-mono"
            type="number"
            min={1}
            max={65535}
            aria-label={t('fwx.targetPort')}
            placeholder={t('fwx.targetPort')}
            value={targetPort}
            disabled={locked}
            onChange={(e) => setTargetPort(e.target.value)}
          />
          <Input
            aria-label={t('fw.comment')}
            placeholder={t('fw.comment')}
            value={comment}
            maxLength={120}
            disabled={locked}
            onChange={(e) => setComment(e.target.value)}
          />
          <AsyncButton
            ref={addButton}
            disabled={
              locked ||
              !targetIp.trim() ||
              ![srcPort, targetPort].every(
                (p) => /^\d+$/.test(p) && Number(p) > 0 && Number(p) <= 65535,
              )
            }
            onClick={add}
          >
            <Plus weight="bold" />
            {t('fwx.addForward')}
          </AsyncButton>
        </form>
        <div className="overflow-hidden rounded-md border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('fwx.listenPort')}</TableHead>
                <TableHead>{t('fwx.targetHost')}</TableHead>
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
                    <TableCell className="font-mono">
                      {r.src_port}/{r.protocol.toUpperCase()}
                    </TableCell>
                    <TableCell className="font-mono">
                      {r.target_ip}:{r.target_port}
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground">
                      {r.comment || '—'}{' '}
                      <Badge variant="outline" className="ml-1 font-mono">
                        {r.backend}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-right">
                      <AsyncButton
                        size="icon-sm"
                        variant="ghost"
                        disabled={locked || r.backend !== backend}
                        aria-label={t('fw.removeRule', { target: r.src_port + '/' + r.protocol })}
                        confirm={{
                          title: t('fw.removeRule', { target: r.src_port + '/' + r.protocol }),
                          description:
                            r.src_port +
                            '/' +
                            r.protocol +
                            ' → ' +
                            r.target_ip +
                            ':' +
                            r.target_port,
                          destructive: true,
                          confirmText: t('common.delete'),
                        }}
                        onClick={() =>
                          change(async () => {
                            await api.delete(`/firewall/forwards/${r.id}`);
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
