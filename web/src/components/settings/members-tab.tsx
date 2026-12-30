import { useCallback, useEffect, useState } from 'react';
import { Plus, Trash } from '@phosphor-icons/react';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/common/async-button';
import { Alert, AlertDescription } from '@/components/ui/alert';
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
import { validMemberName, validPassword, MEMBER_PASSWORD } from '@/lib/auth/credentials';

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
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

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

  const loadMembers = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.get<Member[]>('/members');
      setMembers(res || []);
      setLoadError('');
    } catch (err: unknown) {
      const message = errorMessage(err);
      setLoadError(message);
      toast.error(message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (active) void loadMembers();
    });
    return () => {
      active = false;
    };
  }, [loadMembers]);

  function toggleCreate(open: boolean) {
    setNewMemberOpen(open);
    if (!open) {
      setMUser('');
      setMPass('');
      setMRole('operator');
    }
  }

  async function createMember() {
    const username = mUser.trim();
    if (!validMemberName(username)) {
      toast.error(t('set.memberNameRule'));
      return;
    }
    if (!validPassword(mPass, MEMBER_PASSWORD)) {
      toast.error(t('set.passwordRule', MEMBER_PASSWORD));
      return;
    }
    try {
      await api.post('/members', { username, password: mPass, role: mRole });
      toggleCreate(false);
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
    if (editPassword && !validPassword(editPassword, MEMBER_PASSWORD)) {
      toast.error(t('set.passwordRule', MEMBER_PASSWORD));
      return;
    }
    try {
      await api.put(`/members/${editMember.id}`, {
        role: editRole,
        install_ids: editRole === 'operator' ? granted : [],
        enabled: editEnabled,
        password: editPassword || undefined,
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
      {loadError && (
        <Alert variant="destructive" className="mb-4">
          <AlertDescription className="flex flex-wrap items-center gap-2">
            <span className="min-w-0 flex-1 break-words">{loadError}</span>
            <Button size="sm" variant="outline" onClick={() => void loadMembers()}>
              {t('common.refresh')}
            </Button>
          </AlertDescription>
        </Alert>
      )}
      <Card>
        <CardHeader className="flex-wrap gap-3">
          <div className="space-y-1">
            <CardTitle>{t('set.members')}</CardTitle>
            <p className="text-xs text-muted-foreground">{t('set.rbacHint')}</p>
          </div>
          <Button
            size="sm"
            disabled={loading || !!loadError}
            onClick={() => setNewMemberOpen(true)}
          >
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
              {loadError ? (
                <TableRow>
                  <TableCell colSpan={5} className="py-8 text-center text-destructive">
                    {loadError}
                  </TableCell>
                </TableRow>
              ) : loading ? (
                <TableRow>
                  <TableCell colSpan={5} className="py-8 text-center text-muted-foreground">
                    {t('common.loading')}
                  </TableCell>
                </TableRow>
              ) : members.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={5} className="py-8 text-center text-muted-foreground">
                    {t('common.empty')}
                  </TableCell>
                </TableRow>
              ) : (
                members.map((m) => (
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
                          <Badge variant="secondary" className="font-mono text-xs tabular-nums">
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
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Dialog open={newMemberOpen} onOpenChange={toggleCreate}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('set.addMember')}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <Input
              autoComplete="username"
              aria-label={t('set.username')}
              value={mUser}
              onChange={(e) => setMUser(e.target.value)}
              placeholder={t('set.username')}
            />
            <Input
              type="password"
              autoComplete="new-password"
              aria-label={t('set.initialPassword')}
              value={mPass}
              onChange={(e) => setMPass(e.target.value)}
              placeholder={t('set.initialPassword')}
            />
            <NativeSelect
              aria-label={t('set.role')}
              value={mRole}
              onChange={(e) => setMRole(e.target.value)}
            >
              <NativeSelectOption value="operator">{t('set.roleOperator')}</NativeSelectOption>
              <NativeSelectOption value="viewer">{t('set.roleViewer')}</NativeSelectOption>
              <NativeSelectOption value="admin">{t('set.roleAdmin')}</NativeSelectOption>
            </NativeSelect>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => toggleCreate(false)}>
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
              <NativeSelect
                aria-label={t('set.role')}
                value={editRole}
                onChange={(e) => setEditRole(e.target.value)}
              >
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
                        <span className="ml-auto shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-muted-foreground">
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
              <Switch
                aria-label={t('set.memberActive')}
                checked={editEnabled}
                onCheckedChange={setEditEnabled}
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs font-medium">{t('set.resetPasswordLabel')}</Label>
              <Input
                type="password"
                autoComplete="new-password"
                aria-label={t('set.resetPasswordLabel')}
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
            <Button
              variant="outline"
              onClick={() => {
                setEditMember(null);
                setEditPassword('');
              }}
            >
              {t('common.cancel')}
            </Button>
            <AsyncButton onClick={saveEditMember}>{t('common.save')}</AsyncButton>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
