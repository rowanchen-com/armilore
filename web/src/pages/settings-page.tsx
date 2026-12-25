import { useCallback, useEffect, useId, useState } from 'react';
import { Key, Plus, RefreshCw, Save, Shield, Trash2 } from 'lucide-react';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/async-button';
import { OneTimeSecret } from '@/components/one-time-secret';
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
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ACCENTS, type Accent } from '@/contexts/theme-context';
import { useAuth } from '@/hooks/use-auth';
import { useI18n } from '@/hooks/use-i18n';
import { useTheme } from '@/hooks/use-theme';
import { api, errorMessage, getBasePath } from '@/lib/api';
import { formatTimestamp } from '@/lib/format';
import { isLocale, LOCALE_OPTIONS, type MessageKey } from '@/lib/i18n';
import { cn } from '@/lib/utils';

type SettingsTab = 'general' | 'account' | 'access' | 'members' | 'tokens';

interface MfaSetup {
  secret: string;
  qr_data_url: string;
}

interface Member {
  id: number;
  username: string;
  role: string;
  enabled: boolean;
  mfa_enabled: boolean;
}

interface ApiToken {
  id: number;
  name: string;
  scope: string;
  created_at: number;
}

/** Swatch fill and name for each accent preset; the colors mirror `--primary` in `globals.css`. */
const ACCENT_SWATCHES: Record<Accent, { color: string; labelKey: MessageKey }> = {
  cobalt: { color: '#2563eb', labelKey: 'set.accentCobalt' },
  indigo: { color: '#4f46e5', labelKey: 'set.accentIndigo' },
  emerald: { color: '#059669', labelKey: 'set.accentEmerald' },
  amber: { color: '#d97706', labelKey: 'set.accentAmber' },
  rose: { color: '#e11d48', labelKey: 'set.accentRose' },
};

export function SettingsPage() {
  const { locale, setLocale, t } = useI18n();
  const { dark, setDark, accent, setAccent } = useTheme();
  const { isAdmin } = useAuth();
  const fieldId = useId();
  const [selectedTab, setSelectedTab] = useState<SettingsTab>('general');

  // Panel access state
  const [listen, setListen] = useState('0.0.0.0:18080');
  const [entrance, setEntrance] = useState('armilore');
  const [tlsEnabled, setTlsEnabled] = useState(true);
  const [bindDomainEnabled, setBindDomainEnabled] = useState(false);
  const [bindDomain, setBindDomain] = useState('');

  // Password & MFA
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [mfaEnabled, setMfaEnabled] = useState(false);
  const [mfa, setMfa] = useState<MfaSetup | null>(null);
  const [code, setCode] = useState('');
  async function factor() {
    const action = mfaEnabled ? 'disable' : mfa ? 'enable' : 'setup';
    try {
      const result = await api.post<MfaSetup>('/auth/mfa', {
        action,
        secret: mfa?.secret || '',
        password: currentPassword,
        code,
      });
      if (action === 'setup') {
        setMfa(result);
      } else {
        setMfa(null);
        setCode('');
        setCurrentPassword('');
        setMfaEnabled(action === 'enable');
        toast.success(t('common.success'));
      }
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  // Members & Tokens
  const [members, setMembers] = useState<Member[]>([]);
  const [tokens, setTokens] = useState<ApiToken[]>([]);

  const [newMemberOpen, setNewMemberOpen] = useState(false);
  const [mUser, setMUser] = useState('');
  const [mPass, setMPass] = useState('');
  const [mRole, setMRole] = useState('operator');

  const [newTokenOpen, setNewTokenOpen] = useState(false);
  const [tName, setTName] = useState('');
  const [tScope, setTScope] = useState('read');
  const [rawToken, setRawToken] = useState<string | null>(null);

  const loadAll = useCallback(() => {
    const request = isAdmin
      ? Promise.all([
          api.get<{
            listen: string;
            entrance: string;
            tls_enabled: boolean;
            bind_domain_enabled: boolean;
            bind_domain: string;
          }>('/panel/access'),
          api.get<{ enabled: boolean }>('/auth/mfa'),
          api.get<Member[]>('/members'),
          api.get<ApiToken[]>('/tokens'),
        ]).then(([acc, mfa, mem, tok]) => {
          setListen(acc.listen);
          setEntrance(acc.entrance);
          setTlsEnabled(acc.tls_enabled);
          setBindDomainEnabled(acc.bind_domain_enabled);
          setBindDomain(acc.bind_domain);
          setMfaEnabled(mfa.enabled);
          setMembers(mem || []);
          setTokens(tok || []);
        })
      : api.get<{ enabled: boolean }>('/auth/mfa').then((mfa) => {
          // Non-admin: only own password/TOTP status is readable here.
          setMfaEnabled(mfa.enabled);
          setListen('0.0.0.0:18080');
          setEntrance('armilore');
          setTlsEnabled(true);
          setBindDomainEnabled(false);
          setBindDomain('');
          setMembers([]);
          setTokens([]);
        });
    return request.catch(() => {
      // non-admin or initial load
    });
  }, [isAdmin]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // A tab the current role cannot open falls back to General.
  const tabHidden = isAdmin
    ? selectedTab === 'account'
    : selectedTab === 'access' || selectedTab === 'members' || selectedTab === 'tokens';
  const tab: SettingsTab = tabHidden ? 'general' : selectedTab;

  async function saveAccess() {
    if (!isAdmin) return;
    try {
      const res = await api.put<{ restart_required: boolean }>('/panel/access', {
        listen,
        entrance,
        tls_enabled: tlsEnabled,
        bind_domain_enabled: bindDomainEnabled,
        bind_domain: bindDomain,
      });
      toast.success(res.restart_required ? t('set.savedRestart') : t('common.save'));
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  async function regenerateCert() {
    if (!isAdmin) return;
    try {
      await api.post('/panel/cert', { action: 'regenerate_self_signed' });
      toast.success(t('set.certRegenerated'));
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  async function createMember() {
    try {
      await api.post('/members', { username: mUser, password: mPass, role: mRole });
      setNewMemberOpen(false);
      setMUser('');
      setMPass('');
      await loadAll();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  async function deleteMember(member: Member) {
    try {
      await api.delete(`/members/${member.id}`);
      await loadAll();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  async function createToken() {
    try {
      const res = await api.post<{ token: string }>('/tokens', { name: tName, scope: tScope });
      setRawToken(res.token);
      setTName('');
      await loadAll();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  async function deleteToken(token: ApiToken) {
    try {
      await api.delete(`/tokens/${token.id}`);
      await loadAll();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  async function changePwd() {
    if (!currentPassword || newPassword.length < 12) {
      toast.error(t('set.passwordInvalid'));
      return;
    }
    try {
      await api.post('/auth/password', {
        current_password: currentPassword,
        new_password: newPassword,
      });
      setCurrentPassword('');
      setNewPassword('');
      window.location.replace(getBasePath() + '/login');
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  const tabs = isAdmin
    ? ([
        ['general', t('set.general')],
        ['access', t('set.access')],
        ['members', t('set.members')],
        ['tokens', t('set.tokens')],
      ] as const)
    : ([
        ['general', t('set.general')],
        ['account', t('set.account')],
      ] as const);

  const passwordCard = (
    <Card>
      <CardHeader>
        <CardTitle>{isAdmin ? t('set.password') : t('set.accountPassword')}</CardTitle>
        <Badge variant={mfaEnabled ? 'success' : 'secondary'}>
          {t('set.mfa')}: {mfaEnabled ? t('common.enabled') : t('common.disabled')}
        </Badge>
      </CardHeader>
      <CardContent className="space-y-3">
        <Input
          type="password"
          value={currentPassword}
          onChange={(e) => setCurrentPassword(e.target.value)}
          placeholder={t('set.currentPassword')}
        />
        <Input
          type="password"
          value={newPassword}
          onChange={(e) => setNewPassword(e.target.value)}
          placeholder={t('set.newPassword')}
        />
        <AsyncButton onClick={changePwd}>{t('set.updatePassword')}</AsyncButton>
        <div className="space-y-3 border-t pt-4">
          {mfa && (
            <div className="space-y-2">
              {mfa.qr_data_url && (
                <img alt={t('set.mfa')} width={176} height={176} src={mfa.qr_data_url} />
              )}
              <code className="break-all select-text">{mfa.secret}</code>
              <p className="text-xs text-muted-foreground">{t('factor.hint')}</p>
            </div>
          )}
          {(mfa || mfaEnabled) && (
            <Input
              autoComplete="one-time-code"
              inputMode="numeric"
              maxLength={6}
              placeholder={t('factor.code')}
              value={code}
              onChange={(event) => setCode(event.target.value)}
            />
          )}
          <div className="flex gap-2">
            <AsyncButton
              variant="outline"
              disabled={!currentPassword || ((!!mfa || mfaEnabled) && code.length !== 6)}
              onClick={factor}
            >
              {t(mfaEnabled ? 'factor.off' : mfa ? 'factor.enable' : 'factor.setup')}
            </AsyncButton>
            {mfa && (
              <Button
                variant="ghost"
                onClick={() => {
                  setCode('');
                  setMfa(null);
                }}
              >
                {t('common.cancel')}
              </Button>
            )}
          </div>
        </div>
      </CardContent>
    </Card>
  );

  return (
    <div className="space-y-grid">
      <Tabs value={tab} onValueChange={(value) => setSelectedTab(value as SettingsTab)}>
        <TabsList>
          {tabs.map(([key, label]) => (
            <TabsTrigger key={key} value={key}>
              {label}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>

      {!isAdmin && (
        <Alert variant="warning" className="text-xs">
          <AlertDescription>{t('set.readOnly')}</AlertDescription>
        </Alert>
      )}

      {/* General & theme (deliberately no large-text mode) */}
      {tab === 'general' && (
        <Card>
          <CardHeader>
            <CardTitle>{t('set.general')}</CardTitle>
          </CardHeader>
          <CardContent className="max-w-[680px] space-y-6">
            <div className="flex items-center justify-between gap-4">
              <div>
                <div className="font-medium">{t('set.theme')}</div>
                <div className="text-xs text-muted-foreground">{t('set.themeDesc')}</div>
              </div>
              <Tabs
                value={dark ? 'dark' : 'light'}
                onValueChange={(value) => setDark(value === 'dark')}
              >
                <TabsList>
                  <TabsTrigger value="light">{t('set.light')}</TabsTrigger>
                  <TabsTrigger value="dark">{t('set.dark')}</TabsTrigger>
                </TabsList>
              </Tabs>
            </div>

            <div className="flex items-center justify-between gap-4 border-t pt-5">
              <div>
                <div className="font-medium">{t('set.accent')}</div>
              </div>
              <div className="flex items-center gap-2">
                {ACCENTS.map((id) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setAccent(id)}
                    title={t(ACCENT_SWATCHES[id].labelKey)}
                    className={cn(
                      'size-7 cursor-pointer rounded-full border-2 transition-transform',
                      accent === id
                        ? 'scale-110 border-foreground'
                        : 'border-transparent opacity-80 hover:opacity-100',
                    )}
                    style={{ backgroundColor: ACCENT_SWATCHES[id].color }}
                  />
                ))}
              </div>
            </div>

            <div className="flex items-center justify-between gap-4 border-t pt-5">
              <div className="font-medium">{t('set.language')}</div>
              <Tabs
                value={locale}
                onValueChange={(value) => {
                  if (isLocale(value)) setLocale(value);
                }}
              >
                <TabsList>
                  {LOCALE_OPTIONS.map((opt) => (
                    <TabsTrigger key={opt.value} value={opt.value}>
                      {opt.label}
                    </TabsTrigger>
                  ))}
                </TabsList>
              </Tabs>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Account (non-admin): own password & TOTP only */}
      {!isAdmin && tab === 'account' && (
        <div className="space-y-grid">
          <div className="rounded-md border bg-muted px-3.5 py-2.5 text-xs text-subtle-foreground">
            {t('set.accountHint')}
          </div>
          <div className="grid grid-cols-1 gap-grid xl:grid-cols-2">{passwordCard}</div>
        </div>
      )}

      {/* Security & HTTPS (admin only) */}
      {isAdmin && tab === 'access' && (
        <div className="grid grid-cols-1 gap-grid xl:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle>
                <Shield className="size-4 text-primary" />
                {t('set.access')}
              </CardTitle>
              <AsyncButton size="sm" onClick={saveAccess}>
                <Save className="size-3.5" />
                {t('common.save')}
              </AsyncButton>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex items-center justify-between gap-4 rounded-md border bg-muted p-3.5">
                <div>
                  <div className="font-medium">{t('set.https')}</div>
                  <div className="mt-0.5 text-xs text-muted-foreground">{t('set.httpsDesc')}</div>
                </div>
                <Switch checked={tlsEnabled} onCheckedChange={setTlsEnabled} />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <Label
                    htmlFor={`${fieldId}-listen`}
                    className="mb-1 text-xs font-normal text-muted-foreground"
                  >
                    {t('set.listen')}
                  </Label>
                  <Input
                    id={`${fieldId}-listen`}
                    value={listen}
                    onChange={(e) => setListen(e.target.value)}
                    className="font-mono tabular-nums"
                  />
                </div>
                <div>
                  <Label
                    htmlFor={`${fieldId}-entrance`}
                    className="mb-1 text-xs font-normal text-muted-foreground"
                  >
                    {t('set.entrance')}
                  </Label>
                  <Input
                    id={`${fieldId}-entrance`}
                    value={entrance}
                    onChange={(e) => setEntrance(e.target.value)}
                    className="font-mono tabular-nums"
                  />
                </div>
              </div>

              <div className="flex items-center justify-between gap-4 pt-1">
                <span className="text-sm font-medium">{t('set.bindDomain')}</span>
                <Switch checked={bindDomainEnabled} onCheckedChange={setBindDomainEnabled} />
              </div>

              {bindDomainEnabled && (
                <Input
                  value={bindDomain}
                  onChange={(e) => setBindDomain(e.target.value)}
                  placeholder="panel.example.com"
                />
              )}

              <div className="flex flex-wrap gap-2 border-t pt-4">
                <AsyncButton
                  variant="outline"
                  size="sm"
                  confirm={{
                    title: t('set.regenCertTitle'),
                    description: t('set.regenCertDesc'),
                    confirmText: t('set.regenCertConfirm'),
                    destructive: true,
                  }}
                  onClick={regenerateCert}
                >
                  <RefreshCw className="size-3.5" />
                  {t('set.regenCert')}
                </AsyncButton>
              </div>
            </CardContent>
          </Card>

          {passwordCard}
        </div>
      )}

      {/* Members */}
      {isAdmin && tab === 'members' && (
        <Card>
          <CardHeader>
            <CardTitle>{t('set.members')}</CardTitle>
            <Button size="sm" onClick={() => setNewMemberOpen(true)}>
              <Plus />
              {t('set.addMember')}
            </Button>
          </CardHeader>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('set.username')}</TableHead>
                  <TableHead>{t('set.role')}</TableHead>
                  <TableHead>{t('set.memberMfa')}</TableHead>
                  <TableHead className="text-right">{t('common.actions')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {members.map((m) => (
                  <TableRow key={m.id}>
                    <TableCell className="font-medium">{m.username}</TableCell>
                    <TableCell>
                      <Badge variant={m.role === 'admin' ? 'default' : 'secondary'}>{m.role}</Badge>
                    </TableCell>
                    <TableCell>{m.mfa_enabled ? t('set.mfaOn') : t('set.mfaOff')}</TableCell>
                    <TableCell className="text-right">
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
                        <Trash2 className="text-destructive" />
                      </AsyncButton>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      {/* API Tokens */}
      {isAdmin && tab === 'tokens' && (
        <Card>
          <CardHeader>
            <CardTitle>
              <Key className="size-4 text-primary" />
              {t('set.tokens')}
            </CardTitle>
            <Button size="sm" onClick={() => setNewTokenOpen(true)}>
              <Plus />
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
                      <TableCell className="font-medium">{tk.name}</TableCell>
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
                          <Trash2 className="text-destructive" />
                        </AsyncButton>
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      {/* New Member Dialog */}
      {isAdmin && (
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
      )}

      {/* New Token Dialog */}
      {isAdmin && (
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
      )}
    </div>
  );
}
