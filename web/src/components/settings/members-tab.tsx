import { useCallback, useEffect, useState } from 'react';
import { Plus, Trash } from '@phosphor-icons/react';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/async-button';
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
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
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

interface Member {
  install_ids: number[];
  id: number;
  username: string;
  role: string;
  enabled: boolean;
  mfa_enabled: boolean;
}

interface ServiceChoice {
  install_id: number;
  name: string;
  app_name: string;
  actions: { id: string }[];
}

export function MembersSettingsTab() {
  const { t } = useI18n();
  const [members, setMembers] = useState<Member[]>([]);

  const [newMemberOpen, setNewMemberOpen] = useState(false);
  const [mUser, setMUser] = useState('');
  const [mPass, setMPass] = useState('');
  const [mRole, setMRole] = useState('operator');

  const [editMember, setEditMember] = useState<Member | null>(null);
  const [granted, setGranted] = useState<number[]>([]);
  const [serviceChoices, setServiceChoices] = useState<ServiceChoice[]>([]);
  const [editRole, setEditRole] = useState('operator');
  const [editEnabled, setEditEnabled] = useState(true);
  const [editPassword, setEditPassword] = useState('');
  const [editResetMfa, setEditResetMfa] = useState(false);

  const loadMembers = useCallback(
    () =>
      api
        .get<Member[]>('/members')
        .then((res) => setMembers(res || []))
        .catch((err: unknown) => toast.error(errorMessage(err))),
    [],
  );

  useEffect(() => {
    void loadMembers();
  }, [loadMembers]);

  async function createMember() {
    try {
      await api.post('/members', { username: mUser, password: mPass, role: mRole });
      setNewMemberOpen(false);
      setMUser('');
      setMPass('');
      await loadMembers();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  function openEditMember(member: Member) {
    setEditMember(member);
    setGranted(member.install_ids ?? []);
    setServiceChoices([]);
    void api
      .get<ServiceChoice[]>('/apps/installed', true)
      .then((items) =>
        setServiceChoices(
          items.filter((item) =>
            item.actions.some((a) => ['start', 'stop', 'restart', 'reload'].includes(a.id)),
          ),
        ),
      )
      .catch((e: unknown) => toast.error(errorMessage(e)));
    setEditRole(member.role);
    setEditEnabled(member.enabled);
    setEditPassword('');
    setEditResetMfa(false);
  }

  async function saveEditMember() {
    if (!editMember) return;
    try {
      await api.put(`/members/${editMember.id}`, {
        role: editRole,
        install_ids: editRole === 'operator' ? granted : [],
        enabled: editEnabled,
        password: editPassword.trim() ? editPassword : undefined,
        reset_mfa: editResetMfa,
      });
      toast.success(t('set.memberUpdated'));
      setEditMember(null);
      setEditPassword('');
      await loadMembers();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  async function deleteMember(member: Member) {
    try {
      await api.delete(`/members/${member.id}`);
      await loadMembers();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  return (
    <>
      <Card>
        <CardHeader className="flex-wrap gap-3">
          <div className="space-y-1">
            <CardTitle>{t('set.members')}</CardTitle>
            <p className="text-xs text-muted-foreground">{t('set.rbacHint')}</p>
          </div>
          <Button size="sm" onClick={() => setNewMemberOpen(true)}>
            <Plus weight="bold" />
            {t('set.addMember')}
          </Button>
        </CardHeader>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('set.username')}</TableHead>
                <TableHead>{t('set.role')}</TableHead>
                <TableHead>{t('common.status')}</TableHead>
                <TableHead>{t('set.memberMfa')}</TableHead>
                <TableHead className="text-right">{t('common.actions')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {members.map((m) => (
                <TableRow key={m.id}>
                  <TableCell className="font-medium">{m.username}</TableCell>
                  <TableCell>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge variant={m.role === 'admin' ? 'default' : 'outline'}>
                        {m.role === 'admin'
                          ? t('set.roleAdmin')
                          : m.role === 'operator'
                            ? t('set.roleOperator')
                            : t('set.roleViewer')}
                      </Badge>
                      {m.role === 'operator' && (m.install_ids?.length ?? 0) > 0 && (
                        <Badge variant="secondary" className="font-mono text-[11px] tabular-nums">
                          {m.install_ids.length}
                        </Badge>
                      )}
                    </div>
                  </TableCell>
                  <TableCell>
                    <Badge variant={m.enabled ? 'success' : 'secondary'} dot>
                      {m.enabled ? t('status.enabled') : t('status.disabled')}
                    </Badge>
                  </TableCell>
                  <TableCell>
                    <Badge variant={m.mfa_enabled ? 'success' : 'secondary'}>
                      {m.mfa_enabled ? t('set.mfaOn') : t('set.mfaOff')}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="inline-flex items-center gap-1.5">
                      <Button variant="outline" size="sm" onClick={() => openEditMember(m)}>
                        {t('set.manageMember')}
                      </Button>
                      <AsyncButton
                        variant="ghost"
                        size="icon-sm"
                        disabled={m.role === 'admin'}
                        aria-label={t('common.delete')}
                        title={t('common.delete')}
                        confirm={{
                          title: t('set.memberDeleteTitle', { name: m.username }),
                          description: t('set.memberDeleteDesc'),
                          confirmText: t('common.delete'),
                          destructive: true,
                          typeToConfirm: m.username,
                        }}
                        onClick={() => deleteMember(m)}
                      >
                        <Trash className="text-destructive" />
                      </AsyncButton>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Dialog open={newMemberOpen} onOpenChange={setNewMemberOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('set.addMember')}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <Input
              value={mUser}
              onChange={(e) => setMUser(e.target.value)}
              placeholder={t('set.username')}
            />
            <Input
              type="password"
              value={mPass}
              onChange={(e) => setMPass(e.target.value)}
              placeholder={t('set.initialPassword')}
            />
            <NativeSelect value={mRole} onChange={(e) => setMRole(e.target.value)}>
              <NativeSelectOption value="operator">{t('set.roleOperator')}</NativeSelectOption>
              <NativeSelectOption value="viewer">{t('set.roleViewer')}</NativeSelectOption>
              <NativeSelectOption value="admin">{t('set.roleAdmin')}</NativeSelectOption>
            </NativeSelect>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setNewMemberOpen(false)}>
              {t('common.cancel')}
            </Button>
            <AsyncButton onClick={createMember}>{t('common.create')}</AsyncButton>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={!!editMember}
        onOpenChange={(o) => {
          if (!o) {
            setEditMember(null);
            setEditPassword('');
          }
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>
              {t('set.editMemberTitle', { name: editMember?.username || '' })}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label className="text-xs font-medium">{t('set.role')}</Label>
              <NativeSelect value={editRole} onChange={(e) => setEditRole(e.target.value)}>
                <NativeSelectOption value="admin">{t('set.roleAdmin')}</NativeSelectOption>
                <NativeSelectOption value="operator">{t('set.roleOperator')}</NativeSelectOption>
                <NativeSelectOption value="viewer">{t('set.roleViewer')}</NativeSelectOption>
              </NativeSelect>
            </div>
            {editRole === 'operator' && (
              <fieldset className="space-y-1.5">
                <legend className="text-xs font-medium text-foreground">
                  {t('set.allowedServices')}
                </legend>
                <p className="text-xs text-muted-foreground">{t('set.operatorHint')}</p>
                <div className="max-h-44 divide-y divide-border/60 overflow-y-auto rounded-[8px] border border-border bg-muted/20">
                  {!serviceChoices.length && (
                    <p className="px-3 py-3 text-xs text-muted-foreground">{t('common.empty')}</p>
                  )}
                  {serviceChoices.map((item) => (
                    <label
                      key={item.install_id}
                      className="flex cursor-pointer items-center gap-2.5 px-3 py-2 text-sm transition-colors hover:bg-muted/60"
                    >
                      <input
                        type="checkbox"
                        className="size-4 shrink-0 rounded border-border accent-primary"
                        checked={granted.includes(item.install_id)}
                        onChange={(e) => {
                          const checked = e.currentTarget.checked;
                          setGranted((old) =>
                            checked
                              ? [...old, item.install_id]
                              : old.filter((id) => id !== item.install_id),
                          );
                        }}
                      />
                      <span className="truncate font-medium text-foreground">{item.app_name}</span>
                      {item.name !== item.app_name && (
                        <span className="ml-auto shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
                          {item.name}
                        </span>
                      )}
                    </label>
                  ))}
                </div>
              </fieldset>
            )}
            <div className="flex items-center justify-between rounded-md border border-border bg-muted/35 px-3 py-2.5">
              <div className="space-y-0.5">
                <div className="text-sm font-medium">{t('set.memberActive')}</div>
                <div className="text-xs text-muted-foreground">{t('set.memberActiveDesc')}</div>
              </div>
              <Switch checked={editEnabled} onCheckedChange={setEditEnabled} />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs font-medium">{t('set.resetPasswordLabel')}</Label>
              <Input
                type="password"
                autoComplete="new-password"
                value={editPassword}
                onChange={(e) => setEditPassword(e.target.value)}
                placeholder={t('set.resetPasswordPlaceholder')}
              />
            </div>
            {editMember?.mfa_enabled && (
              <label className="flex cursor-pointer items-center gap-2.5 rounded-md border border-amber-500/40 bg-amber-500/5 px-3 py-2 text-xs text-foreground">
                <input
                  type="checkbox"
                  className="size-4 shrink-0 rounded border-border accent-amber-500"
                  checked={editResetMfa}
                  onChange={(e) => setEditResetMfa(e.target.checked)}
                />
                {t('set.resetMfaLabel')}
              </label>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditMember(null)}>
              {t('common.cancel')}
            </Button>
            <AsyncButton onClick={saveEditMember}>{t('common.save')}</AsyncButton>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
