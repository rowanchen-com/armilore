import { useCallback, useEffect, useState } from 'react';
import { Plus, ShieldWarning, Trash } from '@phosphor-icons/react';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/async-button';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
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

interface ForwardRow {
  id: number;
  protocol: string;
  src_port: number;
  target_ip: string;
  target_port: number;
  comment: string;
  backend: string;
}

interface IpRuleRow {
  id: number;
  address: string;
  action: string;
  comment: string;
  backend: string;
}

interface Fail2banView {
  installed: boolean;
  running: boolean;
  jails: string[];
  sshd_banned: string[];
  maxretry: number;
  bantime: number;
  findtime: number;
}

export function ForwardsTab() {
  const { t } = useI18n();
  const [rows, setRows] = useState<ForwardRow[]>([]);
  const [protocol, setProtocol] = useState<'tcp' | 'udp'>('tcp');
  const [srcPort, setSrcPort] = useState('');
  const [targetIp, setTargetIp] = useState('');
  const [targetPort, setTargetPort] = useState('');
  const [comment, setComment] = useState('');

  const load = useCallback(async () => {
    try {
      setRows((await api.get<ForwardRow[]>('/firewall/forwards')) || []);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }, []);

  useEffect(() => {
    queueMicrotask(() => {
      void load();
    });
  }, [load]);

  async function add() {
    try {
      await api.post('/firewall/forwards', {
        protocol,
        src_port: Number(srcPort),
        target_ip: targetIp.trim(),
        target_port: Number(targetPort),
        comment: comment.trim(),
      });
      toast.success(t('common.create'));
      setSrcPort('');
      setTargetIp('');
      setTargetPort('');
      setComment('');
      await load();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-sm">{t('fwx.tabForwards')}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-6">
          <NativeSelect
            value={protocol}
            onChange={(e) => setProtocol(e.target.value as 'tcp' | 'udp')}
          >
            <NativeSelectOption value="tcp">TCP</NativeSelectOption>
            <NativeSelectOption value="udp">UDP</NativeSelectOption>
          </NativeSelect>
          <Input
            className="font-mono"
            type="number"
            placeholder={t('fwx.listenPort')}
            value={srcPort}
            onChange={(e) => setSrcPort(e.target.value)}
          />
          <Input
            className="font-mono"
            placeholder={t('fwx.targetHost')}
            value={targetIp}
            onChange={(e) => setTargetIp(e.target.value)}
          />
          <Input
            className="font-mono"
            type="number"
            placeholder={t('fwx.targetPort')}
            value={targetPort}
            onChange={(e) => setTargetPort(e.target.value)}
          />
          <Input
            placeholder={t('fw.comment')}
            value={comment}
            onChange={(e) => setComment(e.target.value)}
          />
          <AsyncButton size="sm" onClick={add}>
            <Plus weight="bold" className="size-3.5" />
            {t('fwx.addForward')}
          </AsyncButton>
        </div>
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
              {rows.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={4} className="py-8 text-center text-muted-foreground">
                    {t('common.empty')}
                  </TableCell>
                </TableRow>
              ) : (
                rows.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell className="font-mono">
                      {r.src_port}/{r.protocol.toUpperCase()}
                    </TableCell>
                    <TableCell className="font-mono">
                      {r.target_ip}:{r.target_port}
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground">
                      {r.comment || '—'}{' '}
                      <Badge variant="outline" className="ml-1 font-mono text-2xs">
                        {r.backend}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-right">
                      <AsyncButton
                        size="icon-sm"
                        variant="ghost"
                        onClick={async () => {
                          await api.delete(`/firewall/forwards/${r.id}`);
                          await load();
                        }}
                      >
                        <Trash className="text-destructive" />
                      </AsyncButton>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>
      </CardContent>
    </Card>
  );
}

export function IpRulesTab() {
  const { t } = useI18n();
  const [rows, setRows] = useState<IpRuleRow[]>([]);
  const [address, setAddress] = useState('');
  const [action, setAction] = useState<'deny' | 'allow'>('deny');
  const [comment, setComment] = useState('');

  const load = useCallback(async () => {
    try {
      setRows((await api.get<IpRuleRow[]>('/firewall/ip-rules')) || []);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }, []);

  useEffect(() => {
    queueMicrotask(() => {
      void load();
    });
  }, [load]);

  async function add() {
    try {
      await api.post('/firewall/ip-rules', {
        address: address.trim(),
        action,
        comment: comment.trim(),
      });
      toast.success(t('common.create'));
      setAddress('');
      setComment('');
      await load();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-sm">{t('fwx.tabIpRules')}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
          <Input
            className="font-mono"
            placeholder={t('fwx.ipCidr')}
            value={address}
            onChange={(e) => setAddress(e.target.value)}
          />
          <NativeSelect
            value={action}
            onChange={(e) => setAction(e.target.value as 'deny' | 'allow')}
          >
            <NativeSelectOption value="deny">{t('fw.deny')}</NativeSelectOption>
            <NativeSelectOption value="allow">{t('fw.allow')}</NativeSelectOption>
          </NativeSelect>
          <Input
            placeholder={t('fw.comment')}
            value={comment}
            onChange={(e) => setComment(e.target.value)}
          />
          <AsyncButton size="sm" onClick={add}>
            <Plus weight="bold" className="size-3.5" />
            {t('fwx.addIpRule')}
          </AsyncButton>
        </div>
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
              {rows.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={4} className="py-8 text-center text-muted-foreground">
                    {t('common.empty')}
                  </TableCell>
                </TableRow>
              ) : (
                rows.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell className="font-mono">{r.address}</TableCell>
                    <TableCell>
                      <Badge variant={r.action === 'allow' ? 'success' : 'destructive'} dot>
                        {r.action === 'allow' ? t('fw.allow') : t('fw.deny')}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground">
                      {r.comment || '—'}
                    </TableCell>
                    <TableCell className="text-right">
                      <AsyncButton
                        size="icon-sm"
                        variant="ghost"
                        onClick={async () => {
                          await api.delete(`/firewall/ip-rules/${r.id}`);
                          await load();
                        }}
                      >
                        <Trash className="text-destructive" />
                      </AsyncButton>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>
      </CardContent>
    </Card>
  );
}

export function Fail2banTab() {
  const { t } = useI18n();
  const [f2b, setF2b] = useState<Fail2banView | null>(null);
  const [banIp, setBanIp] = useState('');
  const [maxretry, setMaxretry] = useState('5');
  const [findtime, setFindtime] = useState('600');
  const [bantime, setBantime] = useState('3600');

  const load = useCallback(async () => {
    try {
      const res = await api.get<Fail2banView>('/security/fail2ban');
      setF2b(res);
      setMaxretry(String(res.maxretry || 5));
      setFindtime(String(res.findtime || 600));
      setBantime(String(res.bantime || 3600));
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }, []);

  useEffect(() => {
    queueMicrotask(() => {
      void load();
    });
  }, [load]);

  async function operate(payload: Record<string, unknown>) {
    try {
      await api.post('/security/fail2ban', payload);
      toast.success(t('common.success'));
      setBanIp('');
      await load();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  return (
    <Card>
      <CardHeader className="flex-wrap gap-2">
        <div className="flex items-center gap-2">
          <ShieldWarning className="size-4 text-primary" />
          <CardTitle className="text-sm">{t('fwx.f2bStatus')}</CardTitle>
          <Badge variant={f2b?.running ? 'success' : 'secondary'} dot>
            {f2b?.running ? t('fw.active') : t('fw.inactive')}
          </Badge>
        </div>
        <div className="flex items-center gap-1.5">
          <AsyncButton
            size="sm"
            variant="outline"
            disabled={!f2b?.installed}
            onClick={() => operate({ action: 'start' })}
          >
            {t('sysx.start')}
          </AsyncButton>
          <AsyncButton
            size="sm"
            variant="outline"
            disabled={!f2b?.installed}
            onClick={() => operate({ action: 'restart' })}
          >
            {t('sysx.restart')}
          </AsyncButton>
          <AsyncButton
            size="sm"
            variant="outline"
            disabled={!f2b?.installed}
            onClick={() => operate({ action: 'stop' })}
          >
            {t('sysx.stop')}
          </AsyncButton>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-1 items-end gap-3 rounded-md border bg-muted/20 p-3 sm:grid-cols-4">
          <div className="space-y-1">
            <Label className="text-2xs text-muted-foreground">{t('fwx.f2bMaxRetry')}</Label>
            <Input
              className="font-mono"
              type="number"
              value={maxretry}
              onChange={(e) => setMaxretry(e.target.value)}
            />
          </div>
          <div className="space-y-1">
            <Label className="text-2xs text-muted-foreground">{t('fwx.f2bFindTime')}</Label>
            <Input
              className="font-mono"
              type="number"
              value={findtime}
              onChange={(e) => setFindtime(e.target.value)}
            />
          </div>
          <div className="space-y-1">
            <Label className="text-2xs text-muted-foreground">{t('fwx.f2bBanTime')}</Label>
            <Input
              className="font-mono"
              type="number"
              value={bantime}
              onChange={(e) => setBantime(e.target.value)}
            />
          </div>
          <AsyncButton
            size="sm"
            disabled={!f2b?.installed}
            onClick={() =>
              operate({
                action: 'save_jail',
                jail: 'sshd',
                maxretry: Number(maxretry) || 5,
                findtime: Number(findtime) || 600,
                bantime: Number(bantime) || 3600,
              })
            }
          >
            {t('common.save')}
          </AsyncButton>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Input
            className="max-w-xs font-mono"
            placeholder={t('fwx.f2bBanIp')}
            value={banIp}
            onChange={(e) => setBanIp(e.target.value)}
          />
          <AsyncButton
            size="sm"
            variant="outline"
            disabled={!f2b?.running || !banIp.trim()}
            onClick={() => operate({ action: 'ban', jail: 'sshd', ip: banIp.trim() })}
          >
            {t('fwx.f2bBanIp')}
          </AsyncButton>
        </div>

        <div className="space-y-2">
          <div className="text-xs font-medium text-muted-foreground">
            {t('fwx.f2bBanned')} ({f2b?.sshd_banned?.length ?? 0})
          </div>
          {(f2b?.sshd_banned || []).length === 0 ? (
            <p className="rounded border border-dashed py-6 text-center text-xs text-muted-foreground">
              {t('common.empty')}
            </p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {f2b?.sshd_banned.map((ip) => (
                <div
                  key={ip}
                  className="inline-flex items-center gap-2 rounded-md border px-2.5 py-1 font-mono text-xs"
                >
                  <span>{ip}</span>
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => void operate({ action: 'unban', jail: 'sshd', ip })}
                  >
                    {t('fwx.f2bUnban')}
                  </Button>
                </div>
              ))}
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
