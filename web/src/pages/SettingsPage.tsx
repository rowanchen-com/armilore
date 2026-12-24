import { useCallback, useEffect, useState } from 'react';
import { Copy, Key, Plus, RefreshCw, Save, Shield, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { api, getBasePath } from '@/lib/api';
import { formatTimestamp } from '@/lib/format';
import { LOCALE_OPTIONS } from '@/lib/i18n';
import { type AccentTheme, useTheme } from '@/contexts/ThemeContext';
import { useAuth } from '@/contexts/AuthContext';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Badge } from '@/components/ui/badge';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

const ACCENTS: { id: AccentTheme; label: string; color: string }[] = [
  { id: 'cobalt', label: 'Cobalt', color: '#2563eb' },
  { id: 'indigo', label: 'Indigo', color: '#4f46e5' },
  { id: 'emerald', label: 'Emerald', color: '#059669' },
  { id: 'amber', label: 'Amber', color: '#d97706' },
  { id: 'rose', label: 'Rose', color: '#e11d48' },
];

export function SettingsPage() {
  const { dark, setDark, accent, setAccent, locale, setLocale, t } = useTheme();
  const { session } = useAuth();
  const isAdmin = session?.user.role === 'admin';
  const [tab, setTab] = useState<'general' | 'account' | 'access' | 'members' | 'tokens'>('general');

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
  const [mfa, setMfa] = useState<{secret:string; qr_data_url:string} | null>(null);
  const [code, setCode] = useState('');
  const [waiting, setWaiting] = useState(false);
  async function factor() {
    const action = mfaEnabled ? 'disable' : mfa ? 'enable' : 'setup';
    setWaiting(true);
    try {
      const result = await api.post<{secret:string; qr_data_url:string}>('/auth/mfa', {
        action, secret: mfa?.secret || '', password: currentPassword, code,
      });
      if (action === 'setup') setMfa(result);
      else {
        setMfa(null);
        setCode('');
        setCurrentPassword('');
        setMfaEnabled(action === 'enable');
        toast.success(t('common.success'));
      }
    } catch (err) { toast.error(String(err)); }
    finally { setWaiting(false); }
  }

  // Members & Tokens
  const [members, setMembers] = useState<
    { id: number; username: string; role: string; enabled: boolean; mfa_enabled: boolean }[]
  >([]);
  const [tokens, setTokens] = useState<
    { id: number; name: string; scope: string; created_at: number }[]
  >([]);

  const [newMemberOpen, setNewMemberOpen] = useState(false);
  const [mUser, setMUser] = useState('');
  const [mPass, setMPass] = useState('');
  const [mRole, setMRole] = useState('operator');

  const [newTokenOpen, setNewTokenOpen] = useState(false);
  const [tName, setTName] = useState('');
  const [tScope, setTScope] = useState('read');
  const [rawToken, setRawToken] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    try {
      if (isAdmin) {
        const [acc, mfa, mem, tok] = await Promise.all([
          api.get<{
            listen: string;
            entrance: string;
            tls_enabled: boolean;
            bind_domain_enabled: boolean;
            bind_domain: string;
          }>('/panel/access'),
          api.get<{ enabled: boolean }>('/auth/mfa'),
          api.get<typeof members>('/members'),
          api.get<typeof tokens>('/tokens'),
        ]);
        setListen(acc.listen);
        setEntrance(acc.entrance);
        setTlsEnabled(acc.tls_enabled);
        setBindDomainEnabled(acc.bind_domain_enabled);
        setBindDomain(acc.bind_domain);
        setMfaEnabled(mfa.enabled);
        setMembers(mem || []);
        setTokens(tok || []);
      } else {
        // Non-admin: only own password/TOTP status is readable here.
        const mfa = await api.get<{ enabled: boolean }>('/auth/mfa');
        setMfaEnabled(mfa.enabled);
        setListen('0.0.0.0:18080');
        setEntrance('armilore');
        setTlsEnabled(true);
        setBindDomainEnabled(false);
        setBindDomain('');
        setMembers([]);
        setTokens([]);
      }
    } catch {
      // non-admin or initial load
    }
  }, [isAdmin]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (!isAdmin && (tab === 'access' || tab === 'members' || tab === 'tokens')) {
      setTab('general');
    }
    if (isAdmin && tab === 'account') {
      setTab('general');
    }
  }, [isAdmin, tab]);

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
      toast.success(
        res.restart_required ? '已保存，重启面板进程后生效' : t('common.save')
      );
    } catch (err) {
      toast.error(String(err));
    }
  }

  async function regenerateCert() {
    if (!isAdmin) return;
    try {
      await api.post('/panel/cert', { action: 'regenerate_self_signed' });
      toast.success('已重新签发 20 年自签证书');
    } catch (err) {
      toast.error(String(err));
    }
  }

  async function changePwd() {
    if (!currentPassword || newPassword.length < 12) {
      toast.error('请输入当前密码及至少 12 位新密码');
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
      toast.error(String(err));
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
        <CardTitle>
          <span className="ar-title-mark" />
          {isAdmin ? t('set.password') : t('set.accountPassword')}
        </CardTitle>
        <Badge variant={mfaEnabled ? 'success' : 'secondary'}>
          {t('set.mfa')}: {mfaEnabled ? t('common.enabled') : t('common.disabled')}
        </Badge>
      </CardHeader>
      <CardContent className="space-y-3">
        <Input
          type="password"
          value={currentPassword}
          onChange={(e) => setCurrentPassword(e.target.value)}
          placeholder="当前密码"
        />
        <Input
          type="password"
          value={newPassword}
          onChange={(e) => setNewPassword(e.target.value)}
          placeholder="新密码（至少 12 位）"
        />
        <Button onClick={changePwd}>更新密码</Button>
        <div className="space-y-3 border-t border-[var(--ar-border)] pt-4">
          {mfa && <div className="space-y-2">
            {mfa.qr_data_url && <img alt="TOTP" width={176} height={176} src={mfa.qr_data_url} />}
            <code className="break-all select-text">{mfa.secret}</code>
            <p className="text-xs text-[var(--ar-text-muted)]">{t('factor.hint')}</p>
          </div>}
          {(mfa || mfaEnabled) && <Input autoComplete="one-time-code" inputMode="numeric" maxLength={6} placeholder={t('factor.code')} value={code} onChange={event=>setCode(event.target.value)} />}
          <div className="flex gap-2">
            <Button variant="outline" disabled={waiting || !currentPassword || (!!mfa || mfaEnabled) && code.length !== 6} onClick={factor}>{t(mfaEnabled?'factor.off':mfa?'factor.enable':'factor.setup')}</Button>
            {mfa && <Button variant="ghost" onClick={()=>{ setCode('');setMfa(null); }}>{t('common.cancel')}</Button>}
          </div>
        </div>
      </CardContent>
    </Card>
  );

  return (
    <div className="space-y-[var(--ar-grid-gap)]">
      <div className="ar-segmented">
        {tabs.map(([key, label]) => (
          <button
            key={key}
            type="button"
            data-active={tab === key}
            onClick={() => setTab(key)}
            className="ar-segmented-btn"
          >
            {label}
          </button>
        ))}
      </div>

      {!isAdmin && (
        <div className="rounded-[var(--ar-radius-sm)] border border-[var(--ar-warn)]/30 bg-[var(--ar-warn-soft)] px-3 py-2 text-[var(--ar-fs-xs)] text-[var(--ar-text-secondary)]">
          {t('set.readOnly')}
        </div>
      )}

      {/* General & Theme — STRICTLY NO largeText mode */}
      {tab === 'general' && (
        <Card>
          <CardHeader>
            <CardTitle>
              <span className="ar-title-mark" />
              {t('set.general')}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-6 max-w-[680px]">
            <div className="flex items-center justify-between gap-4">
              <div>
                <div className="font-medium">{t('set.theme')}</div>
                <div className="text-[12px] text-[var(--ar-text-muted)]">
                  Armilore Precision Cockpit Light / Dark
                </div>
              </div>
              <div className="ar-segmented">
                <button
                  type="button"
                  data-active={!dark}
                  onClick={() => setDark(false)}
                  className="ar-segmented-btn"
                >
                  {t('set.light')}
                </button>
                <button
                  type="button"
                  data-active={dark}
                  onClick={() => setDark(true)}
                  className="ar-segmented-btn"
                >
                  {t('set.dark')}
                </button>
              </div>
            </div>

            <div className="flex items-center justify-between gap-4 border-t border-[var(--ar-border)] pt-5">
              <div>
                <div className="font-medium">{t('set.accent')}</div>
              </div>
              <div className="flex items-center gap-2">
                {ACCENTS.map((a) => (
                  <button
                    key={a.id}
                    type="button"
                    onClick={() => setAccent(a.id)}
                    title={a.label}
                    className={`h-7 w-7 rounded-full border-2 transition-transform cursor-pointer ${
                      accent === a.id
                        ? 'scale-110 border-[var(--ar-text)]'
                        : 'border-transparent opacity-80 hover:opacity-100'
                    }`}
                    style={{ backgroundColor: a.color }}
                  />
                ))}
              </div>
            </div>

            <div className="flex items-center justify-between gap-4 border-t border-[var(--ar-border)] pt-5">
              <div className="font-medium">{t('set.language')}</div>
              <div className="ar-segmented">
                {LOCALE_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    data-active={locale === opt.value}
                    onClick={() => setLocale(opt.value)}
                    className="ar-segmented-btn"
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Account (non-admin): own password & TOTP only */}
      {!isAdmin && tab === 'account' && (
        <div className="space-y-[var(--ar-grid-gap)]">
          <div className="rounded-[var(--ar-radius-sm)] border border-[var(--ar-border)] bg-[var(--ar-surface-subtle)] px-3.5 py-2.5 text-[var(--ar-fs-xs)] text-[var(--ar-text-secondary)]">
            {t('set.accountHint')}
          </div>
          <div className="grid grid-cols-1 gap-[var(--ar-grid-gap)] xl:grid-cols-2">
            {passwordCard}
          </div>
        </div>
      )}

      {/* Security & HTTPS (admin only) */}
      {isAdmin && tab === 'access' && (
        <div className="grid grid-cols-1 gap-[var(--ar-grid-gap)] xl:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle>
                <span className="ar-title-mark" />
                <Shield className="h-4 w-4 text-[var(--ar-accent)]" />
                {t('set.access')}
              </CardTitle>
              <Button size="sm" onClick={saveAccess}>
                <Save className="h-3.5 w-3.5" />
                {t('common.save')}
              </Button>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex items-center justify-between gap-4 rounded-[var(--ar-radius-sm)] border border-[var(--ar-border)] bg-[var(--ar-surface-subtle)] p-3.5">
                <div>
                  <div className="font-medium">{t('set.https')}</div>
                  <div className="mt-0.5 text-[12px] text-[var(--ar-text-muted)]">
                    {t('set.httpsDesc')}
                  </div>
                </div>
                <Switch checked={tlsEnabled} onCheckedChange={setTlsEnabled} />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-[12px] text-[var(--ar-text-muted)]">
                    {t('set.listen')}
                  </label>
                  <Input
                    value={listen}
                    onChange={(e) => setListen(e.target.value)}
                    className="font-mono-num"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[12px] text-[var(--ar-text-muted)]">
                    {t('set.entrance')}
                  </label>
                  <Input
                    value={entrance}
                    onChange={(e) => setEntrance(e.target.value)}
                    className="font-mono-num"
                  />
                </div>
              </div>

              <div className="flex items-center justify-between gap-4 pt-1">
                <span className="text-[var(--ar-fs-sm)] font-medium">{t('set.bindDomain')}</span>
                <Switch checked={bindDomainEnabled} onCheckedChange={setBindDomainEnabled} />
              </div>

              {bindDomainEnabled && (
                <Input
                  value={bindDomain}
                  onChange={(e) => setBindDomain(e.target.value)}
                  placeholder="panel.example.com"
                />
              )}

              <div className="flex flex-wrap gap-2 border-t border-[var(--ar-border)] pt-4">
                <Button variant="outline" size="sm" onClick={regenerateCert}>
                  <RefreshCw className="h-3.5 w-3.5" />
                  {t('set.regenCert')}
                </Button>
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
            <CardTitle>
              <span className="ar-title-mark" />
              {t('set.members')}
            </CardTitle>
            <Button size="sm" onClick={() => setNewMemberOpen(true)}>
              <Plus className="h-4 w-4" />
              新增成员
            </Button>
          </CardHeader>
          <CardContent className="p-0">
            <div className="ar-table-wrap">
              <table className="ar-table">
                <thead>
                  <tr>
                    <th>用户名</th>
                    <th>角色</th>
                    <th>2FA</th>
                    <th className="text-right">{t('common.actions')}</th>
                  </tr>
                </thead>
                <tbody>
                  {members.map((m) => (
                    <tr key={m.id}>
                      <td className="font-medium">{m.username}</td>
                      <td>
                        <Badge variant={m.role === 'admin' ? 'default' : 'secondary'}>
                          {m.role}
                        </Badge>
                      </td>
                      <td>{m.mfa_enabled ? 'ON' : 'OFF'}</td>
                      <td className="text-right">
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          disabled={m.role === 'admin'}
                          onClick={async () => {
                            await api.delete(`/members/${m.id}`);
                            void loadAll();
                          }}
                        >
                          <Trash2 className="h-4 w-4 text-[var(--ar-danger)]" />
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}

      {/* API Tokens */}
      {isAdmin && tab === 'tokens' && (
        <Card>
          <CardHeader>
            <CardTitle>
              <span className="ar-title-mark" />
              <Key className="h-4 w-4 text-[var(--ar-accent)]" />
              {t('set.tokens')}
            </CardTitle>
            <Button size="sm" onClick={() => setNewTokenOpen(true)}>
              <Plus className="h-4 w-4" />
              签发令牌
            </Button>
          </CardHeader>
          <CardContent className="p-0">
            <div className="ar-table-wrap">
              <table className="ar-table">
                <thead>
                  <tr>
                    <th>{t('common.name')}</th>
                    <th>权限范围</th>
                    <th>{t('common.created')}</th>
                    <th className="text-right">{t('common.actions')}</th>
                  </tr>
                </thead>
                <tbody>
                  {tokens.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="py-8 text-center text-[var(--ar-text-muted)]">
                        {t('common.empty')}
                      </td>
                    </tr>
                  ) : (
                    tokens.map((tk) => (
                      <tr key={tk.id}>
                        <td className="font-medium">{tk.name}</td>
                        <td>
                          <Badge>{tk.scope}</Badge>
                        </td>
                        <td className="font-mono-num">{formatTimestamp(tk.created_at)}</td>
                        <td className="text-right">
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            onClick={async () => {
                              await api.delete(`/tokens/${tk.id}`);
                              void loadAll();
                            }}
                          >
                            <Trash2 className="h-4 w-4 text-[var(--ar-danger)]" />
                          </Button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}

      {/* New Member Dialog */}
      {isAdmin && (
        <Dialog open={newMemberOpen} onOpenChange={setNewMemberOpen}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>新增成员</DialogTitle>
            </DialogHeader>
            <div className="space-y-3">
              <Input value={mUser} onChange={(e) => setMUser(e.target.value)} placeholder="用户名" />
              <Input
                type="password"
                value={mPass}
                onChange={(e) => setMPass(e.target.value)}
                placeholder="初始密码（至少 8 位）"
              />
              <select
                value={mRole}
                onChange={(e) => setMRole(e.target.value)}
                className="h-[var(--ar-ctrl-h)] w-full rounded-[var(--ar-radius-sm)] border border-[var(--ar-border)] bg-[var(--ar-surface)] px-3 text-[var(--ar-fs-sm)]"
              >
                <option value="operator">Operator</option>
                <option value="viewer">Viewer</option>
                <option value="admin">Admin</option>
              </select>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setNewMemberOpen(false)}>
                {t('common.cancel')}
              </Button>
              <Button
                onClick={async () => {
                  await api.post('/members', { username: mUser, password: mPass, role: mRole });
                  setNewMemberOpen(false);
                  setMUser('');
                  setMPass('');
                  void loadAll();
                }}
              >
                {t('common.create')}
              </Button>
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
              <DialogTitle>签发 API 令牌</DialogTitle>
            </DialogHeader>
            {rawToken ? (
              <div className="space-y-3">
                <div className="rounded-[var(--ar-radius-sm)] border border-[var(--ar-ok)]/40 bg-[var(--ar-ok-soft)] p-3 font-mono-num text-[13px] break-all">
                  {rawToken}
                </div>
                <Button
                  variant="outline"
                  onClick={() => {
                    navigator.clipboard?.writeText(rawToken);
                    toast.success(t('common.copied'));
                  }}
                >
                  <Copy className="h-4 w-4" />
                  {t('common.copy')}
                </Button>
              </div>
            ) : (
              <div className="space-y-3">
                <Input value={tName} onChange={(e) => setTName(e.target.value)} placeholder="令牌名称" />
                <select
                  value={tScope}
                  onChange={(e) => setTScope(e.target.value)}
                  className="h-[var(--ar-ctrl-h)] w-full rounded-[var(--ar-radius-sm)] border border-[var(--ar-border)] bg-[var(--ar-surface)] px-3 text-[var(--ar-fs-sm)]"
                >
                  <option value="read">Read Only</option>
                  <option value="admin">Admin</option>
                </select>
              </div>
            )}
            <DialogFooter>
              <Button variant="outline" onClick={() => setNewTokenOpen(false)}>
                {t('common.close')}
              </Button>
              {!rawToken && (
                <Button
                  onClick={async () => {
                    const res = await api.post<{ token: string }>('/tokens', {
                      name: tName,
                      scope: tScope,
                    });
                    setRawToken(res.token);
                    setTName('');
                    void loadAll();
                  }}
                >
                  {t('common.create')}
                </Button>
              )}
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
