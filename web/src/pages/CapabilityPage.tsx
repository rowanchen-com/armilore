import { useCallback, useEffect, useRef, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { useNavigate } from 'react-router-dom';
import { api } from '@/lib/api';
import { useTheme } from '@/contexts/ThemeContext';
import { useAuth } from '@/contexts/AuthContext';
import { waitForTask, type AppPackage } from '@/pages/AppsPage';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

interface DbProfile {
  name: string;
  engine: string;
  host: string;
  port: number;
  username: string;
  created_at: number;
}

const STORE_CONFIG_HINTS: Record<string, string> = {
  'zh-CN': '请在应用商店中配置安装参数',
  'zh-TW': '請在應用商店中設定安裝參數',
  en: 'Configure install options in the App Store',
};

function installNeedsConfig(app: AppPackage): boolean {
  const install = (app.actions ?? []).find((act) => act.id === 'install');
  return (install?.fields?.length ?? 0) > 0;
}

export function CapabilityPage({ mode }: { mode: 'runtimes' | 'databases' }) {
  const { locale, t } = useTheme();
  const { session } = useAuth();
  const navigate = useNavigate();
  const isAdmin = session?.user.role === 'admin';
  const aliveRef = useRef(true);
  const [apps, setApps] = useState<AppPackage[]>([]);
  const [profiles, setProfiles] = useState<DbProfile[]>([]);
  const [modal, setModal] = useState(false);
  const [installingId, setInstallingId] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [engine, setEngine] = useState('postgres');
  const [host, setHost] = useState('127.0.0.1');
  const [port, setPort] = useState('5432');
  const [username, setUsername] = useState('postgres');
  const [password, setPassword] = useState('');

  const load = useCallback(async () => {
    try {
      const list = await api.get<AppPackage[]>('/apps');
      const groupFilter = mode === 'runtimes' ? ['runtime', 'language'] : ['database', 'cache'];
      setApps((list || []).filter((a) => groupFilter.includes(a.group)));
      if (mode === 'databases') {
        const profs = await api.get<DbProfile[]>('/database-profiles');
        setProfiles(profs || []);
      }
    } catch (err) {
      toast.error(String(err));
    }
  }, [mode]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  async function installApp(app: AppPackage) {
    if (!isAdmin || installingId) return;
    if (installNeedsConfig(app)) {
      // The install action needs parameters; the App Store owns the action form.
      navigate('/apps');
      return;
    }
    setInstallingId(app.id);
    try {
      const queued = await api.post<{ id: number; status: string }>('/tasks/run', {
        package: app.id,
        action: 'install',
      });
      if (!aliveRef.current) return;
      toast(t('apps.actionQueued'));
      const outcome = await waitForTask(queued.id, () => !aliveRef.current);
      if (!aliveRef.current || outcome === 'cancelled') return;
      if (outcome === 'success') {
        toast.success(t('apps.actionSuccess'));
      } else {
        toast.error(t('apps.actionFailed'));
      }
      if (!aliveRef.current) return;
      await load();
    } catch (err) {
      if (aliveRef.current) toast.error(String(err));
    } finally {
      if (aliveRef.current) setInstallingId(null);
    }
  }

  async function saveProfile() {
    if (!name.trim() || !host.trim()) return;
    try {
      await api.post('/database-profiles', {
        name: name.trim(),
        engine,
        host: host.trim(),
        port: Number(port) || 5432,
        username: username.trim(),
        password,
      });
      toast.success(t('common.save'));
      setModal(false);
      setName('');
      setPassword('');
      void load();
    } catch (err) {
      toast.error(String(err));
    }
  }

  return (
    <div className="space-y-[var(--ar-grid-gap)]">
      <Card>
        <CardHeader>
          <CardTitle>
            <span className="ar-title-mark" />
            {mode === 'runtimes' ? t('nav.runtimes') : t('nav.databases')}
          </CardTitle>
        </CardHeader>
        <CardContent>
          {!isAdmin && (
            <div className="mb-3 rounded-[var(--ar-radius-sm)] border border-[var(--ar-warn)]/30 bg-[var(--ar-warn-soft)] px-3 py-2 text-[var(--ar-fs-xs)] text-[var(--ar-text-secondary)]">
              {t('apps.adminOnly')}
            </div>
          )}
          {apps.length === 0 ? (
            <div className="py-8 text-center text-[var(--ar-fs-sm)] text-[var(--ar-text-muted)]">
              {t('common.empty')}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
              {apps.map((a) => (
                <div
                  key={a.id}
                  className="flex items-center justify-between gap-3 rounded-[var(--ar-radius-sm)] border border-[var(--ar-border)] bg-[var(--ar-surface-subtle)] p-4"
                >
                  <div className="min-w-0">
                    <div className="font-semibold text-[var(--ar-text)]">{a.name}</div>
                    <div className="truncate text-[12px] text-[var(--ar-text-muted)]">
                      {a.description?.[locale] || a.description?.['zh-CN'] || a.id}
                    </div>
                    {isAdmin && installNeedsConfig(a) && (
                      <div className="mt-1 text-[11px] text-[var(--ar-text-muted)]">
                        {STORE_CONFIG_HINTS[locale] ?? STORE_CONFIG_HINTS['zh-CN']}
                      </div>
                    )}
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <Badge variant={a.installed ? 'success' : 'secondary'}>v{a.version}</Badge>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={!isAdmin || installingId !== null}
                      title={!isAdmin ? t('apps.adminOnly') : undefined}
                      onClick={() => void installApp(a)}
                    >
                      {installingId === a.id ? t('apps.actionRunning') : t('apps.install')}
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {mode === 'databases' && (
        <Card>
          <CardHeader>
            <CardTitle>
              <span className="ar-title-mark" />
              远程数据库连接配置
            </CardTitle>
            <Button onClick={() => setModal(true)}>
              <Plus className="h-4 w-4" />
              添加连接
            </Button>
          </CardHeader>
          <CardContent className="p-0">
            <div className="ar-table-wrap">
              <table className="ar-table">
                <thead>
                  <tr>
                    <th>{t('common.name')}</th>
                    <th>引擎</th>
                    <th>地址</th>
                    <th>用户名</th>
                    <th className="text-right">{t('common.actions')}</th>
                  </tr>
                </thead>
                <tbody>
                  {profiles.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-8 text-center text-[var(--ar-text-muted)]">
                        {t('common.empty')}
                      </td>
                    </tr>
                  ) : (
                    profiles.map((p) => (
                      <tr key={p.name}>
                        <td className="font-medium">{p.name}</td>
                        <td>
                          <Badge>{p.engine}</Badge>
                        </td>
                        <td className="font-mono-num">
                          {p.host}:{p.port}
                        </td>
                        <td className="font-mono-num">{p.username}</td>
                        <td className="text-right">
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            onClick={async () => {
                              await api.delete(`/database-profiles/${encodeURIComponent(p.name)}`);
                              void load();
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

      <Dialog open={modal} onOpenChange={setModal}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>添加远程数据库</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="连接名称" />
            <div className="grid grid-cols-2 gap-3">
              <select
                value={engine}
                onChange={(e) => setEngine(e.target.value)}
                className="h-[var(--ar-ctrl-h)] rounded-[var(--ar-radius-sm)] border border-[var(--ar-border)] bg-[var(--ar-surface)] px-3 text-[var(--ar-fs-sm)]"
              >
                <option value="postgres">PostgreSQL</option>
                <option value="mysql">MySQL / MariaDB</option>
                <option value="redis">Redis</option>
              </select>
              <Input value={port} onChange={(e) => setPort(e.target.value)} placeholder="5432" />
            </div>
            <Input value={host} onChange={(e) => setHost(e.target.value)} placeholder="127.0.0.1" />
            <div className="grid grid-cols-2 gap-3">
              <Input
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="Username"
              />
              <Input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Password"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setModal(false)}>
              {t('common.cancel')}
            </Button>
            <Button onClick={saveProfile}>{t('common.save')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
