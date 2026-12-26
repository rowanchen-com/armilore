import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { useI18n } from '@/hooks/use-i18n';
import { useConfirm } from '@/hooks/use-confirm';
import { agentCall, type AgentTarget } from '@/lib/agent-target';
import { errorMessage } from '@/lib/api';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import {
  Table,
  TableBody,
  TableRow,
  TableHead,
  TableHeader,
  TableCell,
} from '@/components/ui/table';

interface Rule {
  marker: string;
  port: string;
  source: string;
  action: string;
  protocol: string;
  backend: string;
  comment: string;
  verified: boolean;
  restorable: boolean;
  forgettable: boolean;
}
export interface ManagedRules {
  backend: string;
  editable: boolean;
  enabled: boolean;
  managed_rules: Rule[];
}
const initial = () => ({
  port: '',
  source: '0.0.0.0/0',
  action: 'allow',
  protocol: 'tcp',
  comment: '',
});

export function AgentFirewall({
  node,
  data,
  reload,
  lock,
}: {
  node: AgentTarget;
  data: ManagedRules;
  reload: () => void;
  lock: (busy: boolean) => void;
}) {
  const { t } = useI18n();
  const confirm = useConfirm();
  const [draft, setDraft] = useState(initial);
  const [visible, setVisible] = useState(false);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    lock(visible || saving);
    return () => lock(false);
  }, [visible, saving, lock]);

  async function submit(method: 'create' | 'restore' | 'delete' | 'forget', rule?: Rule) {
    if (saving) return;
    const values = rule ?? draft;
    const port = values.port.trim() + '/' + values.protocol;
    const action = t(values.action === 'allow' ? 'fw.allow' : 'fw.deny');
    if (
      !(await confirm({
        title:
          node.name +
          ' · ' +
          (method === 'forget'
            ? t('fw.forget')
            : method === 'delete'
              ? t('fw.deleteRuleTitle', { port })
              : method === 'restore'
                ? t('fw.restoreTitle', { port })
                : action + ' ' + port),
        description:
          method === 'forget'
            ? t('fw.forgetHint')
            : values.source +
              ' · ' +
              (method === 'delete' ? t('fw.deleteRuleDesc') : t('agx.portHint')),
        destructive: method === 'delete' || values.action === 'deny',
      }))
    )
      return;
    setSaving(true);
    try {
      await agentCall(
        node,
        'firewall.' + method,
        { backend: data.backend, ...(rule ? { marker: rule.marker } : draft) },
        false,
      );
      toast.success(
        t(
          method === 'create'
            ? 'fw.ruleCreated'
            : method === 'forget'
              ? 'fw.forgot'
              : method === 'delete'
                ? 'fw.ruleDeleted'
                : 'common.success',
        ),
      );
      setVisible(false);
      reload();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setSaving(false);
    }
  }
  return (
    <div className="space-y-3 pb-3">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="outline">{data.backend}</Badge>
        <Badge variant={data.enabled ? 'success' : 'secondary'}>
          {t(data.enabled ? 'fw.active' : 'fw.inactive')}
        </Badge>
        {data.editable && (
          <Button
            size="sm"
            className="ml-auto"
            disabled={saving}
            onClick={() => {
              setDraft(initial());
              setVisible(true);
            }}
          >
            {t('fw.addRule')}
          </Button>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        {t(
          !data.editable
            ? 'agx.readOnly'
            : data.backend === 'ufw' && !data.enabled
              ? 'fw.stageHint'
              : data.backend === 'iptables'
                ? 'fw.iptablesHint'
                : 'agx.portHint',
        )}
      </p>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{t('fw.portProtocol')}</TableHead>
            <TableHead>{t('fw.policy')}</TableHead>
            <TableHead>{t('fw.source')}</TableHead>
            <TableHead>{t('fw.comment')}</TableHead>
            <TableHead className="text-right">{t('common.actions')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {data.managed_rules.map((row) => (
            <TableRow key={row.marker}>
              <TableCell className="font-mono">
                {row.port}/{row.protocol}
              </TableCell>
              <TableCell>
                <Badge variant={row.action === 'allow' ? 'success' : 'destructive'}>
                  {t(row.action === 'allow' ? 'fw.allow' : 'fw.deny')}
                </Badge>
              </TableCell>
              <TableCell className="font-mono">{row.source}</TableCell>
              <TableCell>
                {row.comment} <Badge variant="outline">{row.backend}</Badge>{' '}
                {!row.verified && <Badge variant="warning">{t('fw.unverified')}</Badge>}
              </TableCell>
              <TableCell className="text-right">
                {data.editable &&
                  row.backend === data.backend &&
                  (row.verified ? (
                    <Button
                      variant="ghost"
                      className="text-destructive"
                      size="sm"
                      disabled={saving}
                      onClick={() => void submit('delete', row)}
                    >
                      {t('common.delete')}
                    </Button>
                  ) : (
                    row.restorable && (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={saving}
                        onClick={() => void submit('restore', row)}
                      >
                        {t('fw.restore')}
                      </Button>
                    )
                  ))}
                {data.editable &&
                  row.backend === data.backend &&
                  row.forgettable &&
                  !row.verified && (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={saving}
                      onClick={() => void submit('forget', row)}
                    >
                      {t('fw.forget')}
                    </Button>
                  )}
              </TableCell>
            </TableRow>
          ))}
          {data.managed_rules.length === 0 && (
            <TableRow>
              <TableCell colSpan={5} className="text-center text-muted-foreground">
                {t('fw.emptyReadOnly')}
              </TableCell>
            </TableRow>
          )}
        </TableBody>
      </Table>
      <Dialog
        open={visible}
        onOpenChange={(open) => {
          if (!saving) setVisible(open);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {node.name} · {t('fw.addRuleTitle')}
            </DialogTitle>
            <DialogDescription>{t('agx.portHint')}</DialogDescription>
          </DialogHeader>
          <form
            className="grid gap-3 text-sm"
            onSubmit={(e) => {
              e.preventDefault();
              void submit('create');
            }}
          >
            <div className="grid grid-cols-2 gap-3">
              <label className="grid gap-1">
                {t('fw.portLabel')}
                <Input
                  required
                  value={draft.port}
                  onChange={(e) => setDraft({ ...draft, port: e.target.value })}
                  placeholder={t('fw.portPlaceholder')}
                />
              </label>
              <label className="grid gap-1">
                {t('fw.protocolLabel')}
                <NativeSelect
                  value={draft.protocol}
                  onChange={(e) => setDraft({ ...draft, protocol: e.target.value })}
                >
                  <NativeSelectOption value="tcp">TCP</NativeSelectOption>
                  <NativeSelectOption value="udp">UDP</NativeSelectOption>
                  <NativeSelectOption value="any">TCP + UDP</NativeSelectOption>
                </NativeSelect>
              </label>
            </div>
            <label className="grid gap-1">
              {t('fw.policy')}
              <NativeSelect
                value={draft.action}
                onChange={(e) => setDraft({ ...draft, action: e.target.value })}
              >
                <NativeSelectOption value="allow">{t('fw.allow')}</NativeSelectOption>
                <NativeSelectOption value="deny">{t('fw.deny')}</NativeSelectOption>
              </NativeSelect>
            </label>
            <label className="grid gap-1">
              {t('fw.source')}
              <Input
                required
                value={draft.source}
                onChange={(e) => setDraft({ ...draft, source: e.target.value })}
              />
            </label>
            <label className="grid gap-1">
              {t('fw.comment')}
              <Input
                value={draft.comment}
                onChange={(e) => setDraft({ ...draft, comment: e.target.value })}
                placeholder={t('fw.commentPlaceholder')}
              />
            </label>
            <DialogFooter>
              <Button
                variant="outline"
                type="button"
                disabled={saving}
                onClick={() => setVisible(false)}
              >
                {t('common.cancel')}
              </Button>
              <Button disabled={saving} type="submit">
                {t('common.save')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
