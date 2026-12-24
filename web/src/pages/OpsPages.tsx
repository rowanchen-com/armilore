import { useCallback, useEffect, useState } from 'react';
import { Archive, Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { formatBytes, formatTimestamp } from '@/lib/format';
import { useTheme } from '@/contexts/ThemeContext';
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

/* ---------------- Containers ---------------- */
export function ContainersPage() {
  const { t } = useTheme();
  const [available, setAvailable] = useState(false);
  const [items, setItems] = useState<Record<string, string>[]>([]);

  useEffect(() => {
    api
      .get<{ available: boolean; containers: Record<string, string>[] }>('/containers')
      .then((res) => {
        setAvailable(res.available);
        setItems(res.containers || []);
      })
      .catch(() => {});
  }, []);

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <span className="ar-title-mark" />
          {t('nav.containers')}
        </CardTitle>
        <Badge variant={available ? 'success' : 'secondary'}>
          {available ? 'Docker Ready' : 'Docker Unavailable'}
        </Badge>
      </CardHeader>
      <CardContent className="p-0">
        <div className="ar-table-wrap">
          <table className="ar-table">
            <thead>
              <tr>
                <th>ID</th>
                <th>{t('common.name')}</th>
                <th>Image</th>
                <th>{t('common.status')}</th>
                <th>Ports</th>
              </tr>
            </thead>
            <tbody>
              {items.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-10 text-center text-[var(--ar-text-muted)]">
                    {t('common.empty')}
                  </td>
                </tr>
              ) : (
                items.map((c, idx) => (
                  <tr key={idx}>
                    <td className="font-mono-num">{c.ID}</td>
                    <td className="font-medium">{c.Names}</td>
                    <td className="font-mono-num">{c.Image}</td>
                    <td>
                      <Badge variant={c.State === 'running' ? 'success' : 'secondary'}>
                        {c.Status}
                      </Badge>
                    </td>
                    <td className="font-mono-num text-[12px]">{c.Ports || '—'}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </CardContent>
    </Card>
  );
}

/* ---------------- Schedules ---------------- */
interface ScheduleItem {
  id?: number;
  name: string;
  expression: string;
  action: string;
  enabled: boolean;
  retain: number;
  next?: number;
  last_run?: number;
  last_status?: string;
  last_output?: string;
}

const newJob = (): ScheduleItem => ({ name: '', expression: '0 3 * * *', action: 'backup', retain: 0, enabled: true });

export function SchedulesPage() {
  const { t } = useTheme();
  const [items, setItems] = useState<ScheduleItem[]>([]);
  const [draft, edit] = useState<ScheduleItem | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try {
      setItems(await api.get<ScheduleItem[]>('/schedules', true));
      setError('');
    } catch (e) { setError(String(e)); }
  }, []);
  useEffect(() => {
    void load();
    const timer = window.setInterval(() => { if (!document.hidden) void load(); }, 10000);
    return () => clearInterval(timer);
  }, [load]);
  async function perform(row: ScheduleItem, op: 'save'|'remove'|'run') {
    if (busy) return;
    if (op !== 'save' && !window.confirm(t('jobs.' + op) + ' · ' + row.name + '?')) return;
    setBusy(true);
    try {
      if (op === 'remove') await api.delete('/schedules/' + row.id);
      else if (op === 'run') {
        const task = await api.post<{id:number}>('/schedules/' + row.id + '/run', {});
        toast.success(t('jobs.queued') + ' #' + task.id);
      } else {
        const {id,name,expression,action,enabled,retain} = row;
        await api.post('/schedules', {id,name,expression,action,enabled,retain});
        edit(null);
      }
      await load();
    } catch (e) { toast.error(String(e)); }
    finally { setBusy(false); }
  }
  return (
    <Card>
      <CardHeader className="flex-wrap gap-3">
        <div>
          <CardTitle><span className="ar-title-mark" />{t('nav.schedules')}</CardTitle>
          <p className="mt-2 text-xs text-[var(--ar-text-muted)]">{t('jobs.hint')}</p>
        </div>
        <Button onClick={() => edit(newJob())}><Plus className="h-4 w-4" />{t('common.create')}</Button>
      </CardHeader>
      <CardContent className="p-0">
        {error && <p role="alert" className="px-5 text-[var(--ar-danger)]">{error}</p>}
        <div className="ar-table-wrap"><table className="ar-table">
          <thead><tr>
            <th>{t('common.name')}</th><th>Cron · UTC</th><th>{t('jobs.next')}</th>
            <th>{t('jobs.last')}</th><th className="text-right">{t('common.actions')}</th>
          </tr></thead>
          <tbody>
            {!items.length && <tr><td colSpan={5} className="py-10 text-center">{t('common.empty')}</td></tr>}
            {items.map(row => <tr key={row.id}>
              <td><strong>{row.name}</strong><div className="text-xs text-[var(--ar-text-muted)]">{['backup','verify'].includes(row.action) ? t('jobs.'+row.action) : row.action}</div></td>
              <td><code>{row.expression}</code></td>
              <td>{row.next ? formatTimestamp(row.next) : t('common.disabled')}</td>
              <td>
                {row.last_run && <div className="text-xs">{formatTimestamp(row.last_run)}</div>}
                {row.last_status ? <details><summary className="cursor-pointer"><Badge variant={row.last_status==='success'?'success':row.last_status==='running'?'default':'danger'}>{row.last_status}</Badge></summary>
                  <div className="whitespace-normal break-all max-w-xs">{row.last_output}</div></details> : '—'}
              </td>
              <td><div className="flex gap-1 justify-end">
                <Button variant="ghost" size="sm" disabled={busy || row.last_status==='running'} onClick={() => void perform(row,'run')}>{t('jobs.run')}</Button>
                <Button variant="ghost" size="sm" disabled={busy} onClick={() => edit({...row,action:['backup','verify'].includes(row.action)? row.action : 'backup'})}>{t('common.edit')}</Button>
                <Button variant="ghost" size="sm" disabled={busy} onClick={() => void perform({...row, enabled:!row.enabled},'save')}>{t(row.enabled?'jobs.pause':'jobs.resume')}</Button>
                <Button variant="ghost" size="icon-sm" disabled={busy} aria-label={t('common.delete')} onClick={() => void perform(row,'remove')}><Trash2 className="w-4 h-4 text-[var(--ar-danger)]"/></Button>
              </div></td>
            </tr>)}
          </tbody>
        </table></div>
      </CardContent>
      <Dialog open={!!draft} onOpenChange={open => !open && edit(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>{t('nav.schedules')}</DialogTitle></DialogHeader>
          {draft && <form className="space-y-4" onSubmit={event=>{event.preventDefault();void perform(draft,'save');}}>
            <label className="block">{t('common.name')}<Input required value={draft.name} onChange={e=>edit({...draft,name:e.target.value})}/></label>
            <div className="ar-segmented">
              {['backup','verify'].map(action=><button key={action} type="button" data-active={draft.action===action} onClick={()=>edit({...draft,action})}>{t('jobs.'+action)}</button>)}
            </div>
            <label className="block">Cron · UTC<Input value={draft.expression} required onChange={e=>edit({...draft,expression:e.target.value})}/></label>
            {draft.action==='backup' && <label className="block">{t('jobs.retain')}<Input type="number" min={0} max={365} value={draft.retain} onChange={e=>edit({...draft,retain:Number(e.target.value)})}/></label>}
            <label className="flex items-center gap-2"><input type="checkbox" checked={draft.enabled} onChange={e=>edit({...draft,enabled:e.target.checked})}/>{t('common.enabled')}</label>
            <DialogFooter><Button type="button" variant="outline" onClick={()=>edit(null)}>{t('common.cancel')}</Button><Button type="submit" disabled={busy}>{t('common.save')}</Button></DialogFooter>
          </form>}
        </DialogContent>
      </Dialog>
    </Card>
  );
}

/* ---------------- Firewall ---------------- */
export function FirewallPage() {
  const { t } = useTheme();
  const [data, setData] = useState<{
    reports: {tool:string;error:boolean;text:string;truncated?:boolean}[];
    backend: string;
    enabled: boolean;
    rules: { port: string; action: string; source: string; comment: string }[];
  } | null>(null);

  useEffect(() => {
    api.get<typeof data>('/firewall').then(setData).catch(e=>toast.error(String(e)));
  }, []);

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <span className="ar-title-mark" />
          {t('nav.firewall')}
        </CardTitle>
        <Badge variant={data?.enabled?'success':'secondary'}>{!data?t('common.loading'):data.backend==='unavailable'?t('fw.unsupported'):data.backend||t('fw.inactive')}</Badge>
      </CardHeader>
      <CardContent className="p-0">
        <div className="px-5 space-y-2 mb-4">
          <p className="text-xs text-[var(--ar-text-muted)]">{t('fw.hint')}</p>
          {data?.reports?.map(report=><details key={report.tool} className="border rounded-lg border-[var(--ar-border)] p-3">
            <summary className="cursor-pointer font-medium">{report.tool} {report.error ? t('common.failed') : ''}</summary>
            <pre className="mt-3 max-h-72 whitespace-pre-wrap overflow-auto break-all text-xs">{report.text||'—'}{report.truncated?' …':''}</pre>
          </details>)}
        </div>
        <div className="ar-table-wrap">
          <table className="ar-table">
            <thead>
              <tr>
                <th>端口 / 协议</th>
                <th>策略</th>
                <th>来源</th>
                <th>备注</th>
              </tr>
            </thead>
            <tbody>
              {(data?.rules || []).map((r, idx) => (
                <tr key={idx}>
                  <td className="font-mono-num font-medium">{r.port}</td>
                  <td>
                    <Badge variant={r.action==='ACCEPT'?'success':r.action==='DROP'||r.action==='REJECT'?'danger':'secondary'}>{r.action}</Badge>
                  </td>
                  <td className="font-mono-num">{r.source}</td>
                  <td>{r.comment}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </CardContent>
    </Card>
  );
}

/* ---------------- System Resources ---------------- */
export function SystemPage() {
  const { t } = useTheme();
  const [snap, setSnap] = useState<{
    disks: { path: string; device: string; fs_type: string; size: number; used: number; percent: number }[];
    networks: { name: string; mac: string; received: number; sent: number; addresses: string[] }[];
  } | null>(null);

  useEffect(() => {
    api.get<typeof snap>('/system/info').then(setSnap).catch(() => {});
  }, []);

  return (
    <div className="space-y-[var(--ar-grid-gap)]">
      <Card>
        <CardHeader>
          <CardTitle>
            <span className="ar-title-mark" />
            磁盘分区
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <div className="ar-table-wrap">
            <table className="ar-table">
              <thead>
                <tr>
                  <th>挂载点</th>
                  <th>文件系统</th>
                  <th>已用 / 总计</th>
                  <th>使用率</th>
                </tr>
              </thead>
              <tbody>
                {(snap?.disks || []).map((d) => (
                  <tr key={d.path}>
                    <td className="font-mono-num font-medium">{d.path}</td>
                    <td className="font-mono-num">{d.fs_type || '—'}</td>
                    <td className="font-mono-num">
                      {formatBytes(d.used)} / {formatBytes(d.size)}
                    </td>
                    <td className="font-mono-num">{d.percent.toFixed(1)}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>
            <span className="ar-title-mark" />
            网络接口
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <div className="ar-table-wrap">
            <table className="ar-table">
              <thead>
                <tr>
                  <th>{t('common.name')}</th>
                  <th>IP 地址</th>
                  <th>累计接收</th>
                  <th>累计发送</th>
                </tr>
              </thead>
              <tbody>
                {(snap?.networks || []).map((n) => (
                  <tr key={n.name}>
                    <td className="font-medium">{n.name}</td>
                    <td className="font-mono-num text-[12px]">
                      {(n.addresses || []).slice(0, 2).join(', ') || '—'}
                    </td>
                    <td className="font-mono-num">{formatBytes(n.received)}</td>
                    <td className="font-mono-num">{formatBytes(n.sent)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

/* ---------------- Nodes ---------------- */
interface NodeItem {
  id: number;
  name: string;
  group: string;
  host: string;
  port: number;
  ssh_user: string;
}

export function NodesPage() {
  const { t } = useTheme();
  const [nodes, setNodes] = useState<NodeItem[]>([]);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [host, setHost] = useState('');
  const [port, setPort] = useState('22');
  const [sshUser, setSshUser] = useState('root');

  const load = useCallback(async () => {
    setNodes((await api.get<NodeItem[]>('/nodes')) || []);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleCreate() {
    if (!name.trim() || !host.trim()) return;
    await api.post('/nodes', { name, host, port: Number(port) || 22, ssh_user: sshUser });
    toast.success(t('common.create'));
    setOpen(false);
    setName('');
    setHost('');
    void load();
  }

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>
            <span className="ar-title-mark" />
            {t('nav.nodes')}
          </CardTitle>
          <Button onClick={() => setOpen(true)}>
            <Plus className="h-4 w-4" />
            添加主机节点
          </Button>
        </CardHeader>
        <CardContent className="p-0">
          <div className="ar-table-wrap">
            <table className="ar-table">
              <thead>
                <tr>
                  <th>{t('common.name')}</th>
                  <th>地址</th>
                  <th>SSH 用户</th>
                  <th className="text-right">{t('common.actions')}</th>
                </tr>
              </thead>
              <tbody>
                {nodes.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="py-10 text-center text-[var(--ar-text-muted)]">
                      {t('common.empty')}
                    </td>
                  </tr>
                ) : (
                  nodes.map((n) => (
                    <tr key={n.id}>
                      <td className="font-medium">{n.name}</td>
                      <td className="font-mono-num">
                        {n.host}:{n.port}
                      </td>
                      <td className="font-mono-num">{n.ssh_user}</td>
                      <td className="text-right">
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          onClick={async () => {
                            await api.delete(`/nodes/${n.id}`);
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

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>添加主机节点</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="节点名称" />
            <div className="grid grid-cols-3 gap-3">
              <Input
                value={host}
                onChange={(e) => setHost(e.target.value)}
                placeholder="10.0.0.10"
                className="col-span-2"
              />
              <Input value={port} onChange={(e) => setPort(e.target.value)} placeholder="22" />
            </div>
            <Input value={sshUser} onChange={(e) => setSshUser(e.target.value)} placeholder="root" />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              {t('common.cancel')}
            </Button>
            <Button onClick={handleCreate}>{t('common.create')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/* ---------------- Backups ---------------- */
export function BackupsPage() {
  const { t } = useTheme();
  const [dir, setDir] = useState('');
  const [working, setWorking] = useState(false);
  const [verified, setVerified] = useState('');
  async function check(name?:string) {
    setWorking(true);
    try {
      if (name) {
        const {sha256}=await api.post<{sha256:string}>('/backups/'+encodeURIComponent(name)+'/verify',{});
        setVerified(name + ' · SHA-256 ' + sha256);
        toast.success(t('common.success'));
      } else {
        await api.post('/backups',{});
        await load();
        toast.success(t('common.success'));
      }
    } catch (e) { toast.error(String(e)); }
    finally { setWorking(false); }
  }
  const [items, setItems] = useState<{ name: string; size: number; modified: number }[]>([]);

  const load = useCallback(async () => {
    const res = await api.get<{ dir: string; items: typeof items }>('/backups');
    setDir(res.dir);
    setItems(res.items || []);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>
            <span className="ar-title-mark" />
            {t('nav.backups')}
          </CardTitle>
          <div className="font-mono-num mt-1 text-[12px] text-[var(--ar-text-muted)]">{dir}</div>
          {verified && <code className="block break-all text-xs mt-2">{verified}</code>}
        </div>
        <Button disabled={working} onClick={() => void check()}>
          <Archive className="h-4 w-4" />
          {t('jobs.backup')}
        </Button>
      </CardHeader>
      <CardContent className="p-0">
        <div className="ar-table-wrap">
          <table className="ar-table">
            <thead>
              <tr>
                <th>文件名</th>
                <th>大小</th>
                <th>时间</th>
              </tr>
            </thead>
            <tbody>
              {items.length === 0 ? (
                <tr>
                  <td colSpan={3} className="py-10 text-center text-[var(--ar-text-muted)]">
                    {t('common.empty')}
                  </td>
                </tr>
              ) : (
                items.map((item) => (
                  <tr key={item.name}>
                    <td className="font-mono-num font-medium"><Button size="sm" variant="ghost" disabled={working} onClick={()=>void check(item.name)}>{t('jobs.check')}</Button> {item.name}</td>
                    <td className="font-mono-num">{formatBytes(item.size)}</td>
                    <td className="font-mono-num">{formatTimestamp(item.modified)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </CardContent>
    </Card>
  );
}

/* ---------------- Tasks ---------------- */
interface TaskRow {
  id: number;
  package: string;
  action: string;
  target: string;
  status: string;
  output: string;
  created_at: number;
}

export function TasksPage() {
  const { t } = useTheme();
  const [tasks, setTasks] = useState<TaskRow[]>([]);
  const [detail, setDetail] = useState<TaskRow | null>(null);

  useEffect(() => {
    const load = () => api.get<TaskRow[]>('/tasks',true).then(r => {
      setTasks(r || []);
      setDetail(current => current ? r?.find(row => row.id === current.id) || current : null);
    }).catch(e=>toast.error(String(e)));
    void load();
    const timer = window.setInterval(()=>{ if (!document.hidden) void load(); },5000);
    return () => clearInterval(timer);
  }, []);

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>
            <span className="ar-title-mark" />
            {t('nav.tasks')}
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <div className="ar-table-wrap">
            <table className="ar-table">
              <thead>
                <tr>
                  <th>ID</th>
                  <th>包 / 目标</th>
                  <th>动作</th>
                  <th>{t('common.status')}</th>
                  <th>{t('common.created')}</th>
                  <th className="text-right">{t('common.actions')}</th>
                </tr>
              </thead>
              <tbody>
                {tasks.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-10 text-center text-[var(--ar-text-muted)]">
                      {t('common.empty')}
                    </td>
                  </tr>
                ) : (
                  tasks.map((tk) => (
                    <tr key={tk.id}>
                      <td className="font-mono-num">#{tk.id}</td>
                      <td className="font-medium">{tk.package || tk.target || '—'}</td>
                      <td className="font-mono-num">{tk.action}</td>
                      <td>
                        <Badge
                          variant={
                            tk.status === 'success'
                              ? 'success'
                              : tk.status === 'failed'
                                ? 'danger'
                                : 'default'
                          }
                        >
                          {tk.status}
                        </Badge>
                      </td>
                      <td className="font-mono-num">{formatTimestamp(tk.created_at)}</td>
                      <td className="text-right">
                        <Button variant="outline" size="sm" onClick={() => setDetail(tk)}>
                          日志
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

      <Dialog open={!!detail} onOpenChange={(o) => !o && setDetail(null)}>
        <DialogContent className="max-w-[680px]">
          <DialogHeader>
            <DialogTitle>
              Task #{detail?.id} — {detail?.package || detail?.action}
            </DialogTitle>
          </DialogHeader>
          <pre className="font-mono-num max-h-[380px] overflow-auto rounded-[var(--ar-radius-sm)] border border-[var(--ar-border)] bg-[var(--ar-surface-subtle)] p-4 text-[12px] whitespace-pre-wrap">
            {detail?.output || '(no output)'}
          </pre>
        </DialogContent>
      </Dialog>
    </>
  );
}

/* ---------------- Audit Logs ---------------- */
interface LogRow {
  id: number;
  resource: string;
  action: string;
  target: string;
  actor: string;
  client_ip: string;
  status: string;
  created_at: number;
}

export function LogsPage() {
  const { t } = useTheme();
  const [logs, setLogs] = useState<LogRow[]>([]);

  useEffect(() => {
    api.get<LogRow[]>('/logs/operations').then((r) => setLogs(r || [])).catch(() => {});
  }, []);

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <span className="ar-title-mark" />
          {t('nav.logs')}
        </CardTitle>
      </CardHeader>
      <CardContent className="p-0">
        <div className="ar-table-wrap">
          <table className="ar-table">
            <thead>
              <tr>
                <th>时间</th>
                <th>操作者</th>
                <th>资源</th>
                <th>动作</th>
                <th>目标</th>
                <th>来源 IP</th>
                <th>{t('common.status')}</th>
              </tr>
            </thead>
            <tbody>
              {logs.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-[var(--ar-text-muted)]">
                    {t('common.empty')}
                  </td>
                </tr>
              ) : (
                logs.map((l) => (
                  <tr key={l.id}>
                    <td className="font-mono-num">{formatTimestamp(l.created_at)}</td>
                    <td className="font-medium">{l.actor}</td>
                    <td>
                      <Badge variant="secondary">{l.resource}</Badge>
                    </td>
                    <td className="font-mono-num">{l.action}</td>
                    <td className="font-mono-num">{l.target || '—'}</td>
                    <td className="font-mono-num">{l.client_ip}</td>
                    <td>
                      <Badge variant={l.status === 'failed' ? 'danger' : 'success'}>
                        {l.status}
                      </Badge>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </CardContent>
    </Card>
  );
}
