import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { ArrowDown, ArrowUp, GripVertical, Home, Play, Search, Store } from 'lucide-react';
import { toast } from 'sonner';
import { api, apiUrl } from '@/lib/api';
import { useTheme } from '@/contexts/ThemeContext';
import { useAuth } from '@/contexts/AuthContext';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Switch } from '@/components/ui/switch';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

export type AppActionFieldType = 'text' | 'password' | 'select' | 'multiple' | 'directory';

export interface AppActionField {
  key: string;
  label?: Record<string, string>;
  hint?: Record<string, string>;
  type: AppActionFieldType;
  required: boolean;
  default?: string;
  options?: string[];
  /** Optional regex enforced by the backend; declared here for completeness. */
  pattern?: string;
  /** Optional manifest-defined dynamic choices; not part of the form contract yet. */
  choices?: string;
  /** Ask for the package's current version when no explicit default exists. */
  version_default?: boolean;
}

export interface AppAction {
  id: string;
  destructive: boolean;
  label: Record<string, string>;
  /** Parameter form definition. Older backends may omit it entirely. */
  fields?: AppActionField[];
}

export function pickLocalized(
  value: Record<string, string> | undefined | null,
  locale: string,
  fallback: string
): string {
  if (!value) return fallback;
  return value[locale] || value['zh-CN'] || value.en || fallback;
}

const REQUIRED_FIELD_MESSAGES: Record<string, string> = {
  'zh-CN': '请填写必填参数',
  'zh-TW': '請填寫必填參數',
  en: 'Please fill in the required parameters',
};

const TASK_POLL_INTERVAL_MS = 1000;
// Backend actions may legitimately run for up to 30 minutes (TASK_TIMEOUT in
// src/handlers/apps.rs). Keep a margin so we never report failure while the
// installer is still working.
const TASK_POLL_TIMEOUT_MS = 31 * 60 * 1000;

export type TaskOutcome = 'success' | 'failed' | 'timeout' | 'cancelled';

/** Poll GET /tasks/{id} until it leaves `running`, or until the bounded deadline. */
export async function waitForTask(
  taskId: number,
  isCancelled: () => boolean = () => false
): Promise<TaskOutcome> {
  const deadline = Date.now() + TASK_POLL_TIMEOUT_MS;
  while (!isCancelled()) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return 'timeout';
    await new Promise<void>((resolve) => {
      window.setTimeout(resolve, Math.min(TASK_POLL_INTERVAL_MS, remaining));
    });
    if (isCancelled()) return 'cancelled';
    const task = await api.get<{ id: number; status: string }>(`/tasks/${taskId}`, true);
    if (isCancelled()) return 'cancelled';
    if (task && task.status !== 'running') {
      return task.status === 'success' ? 'success' : 'failed';
    }
  }
  return 'cancelled';
}

export interface AppPackage {
  id: string;
  name: string;
  version: string;
  versions: string[];
  group: string;
  kind: string;
  deployment: string;
  homepage: string;
  description: Record<string, string>;
  capabilities: string[];
  actions: AppAction[];
  installed: boolean;
  state: string;
  has_logo: boolean;
  preference: {
    package: string;
    home: boolean;
    position: number;
    ignored_update?: string;
  };
}

/** Static `options` win; the one dynamic catalog source we can resolve locally is the app's own versions. */
export function actionFieldOptions(app: AppPackage, field: AppActionField): string[] {
  if (field.options && field.options.length > 0) return field.options;
  if (field.choices === 'catalog/versions') {
    return app.versions?.length ? app.versions : [app.version];
  }
  return [];
}

export function AppsPage() {
  const { locale, t } = useTheme();
  const { session } = useAuth();
  const isAdmin = session?.user.role === 'admin';
  const aliveRef = useRef(true);
  const [apps, setApps] = useState<AppPackage[]>([]);
  const [tab, setTab] = useState<'all' | 'installed'>('all');
  const [group, setGroup] = useState('all');
  const [query, setQuery] = useState('');
  const [sortMode, setSortMode] = useState(false);
  const [dragId, setDragId] = useState<string | null>(null);
  const [selected, setSelected] = useState<AppPackage | null>(null);
  const [pendingAction, setPendingAction] = useState<AppAction | null>(null);
  const [formValues, setFormValues] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState('');
  const [runningActionId, setRunningActionId] = useState<string | null>(null);
  const submitting = runningActionId !== null;
  const sortActive = sortMode && isAdmin;

  const loadApps = useCallback(async () => {
    try {
      const list = await api.get<AppPackage[]>('/apps');
      setApps(list || []);
    } catch (err) {
      toast.error(String(err));
    }
  }, []);

  useEffect(() => {
    void loadApps();
  }, [loadApps]);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const groups = useMemo(() => {
    const set = new Set<string>();
    for (const a of apps) if (a.group) set.add(a.group);
    return ['all', ...Array.from(set).sort()];
  }, [apps]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return apps.filter((a) => {
      if (tab === 'installed' && !a.installed) return false;
      if (group !== 'all' && a.group !== group) return false;
      if (!q) return true;
      const desc = a.description?.[locale] || a.description?.['zh-CN'] || a.description?.en || '';
      return (
        a.name.toLowerCase().includes(q) ||
        a.id.toLowerCase().includes(q) ||
        desc.toLowerCase().includes(q)
      );
    });
  }, [apps, tab, group, query, locale]);

  async function toggleHome(app: AppPackage, nextHome: boolean) {
    if (!app.installed || !isAdmin) return;
    try {
      await api.put('/apps/preference', {
        package: app.id,
        home: nextHome,
        position: app.preference.position || 0,
      });
      setApps((prev) =>
        prev.map((item) =>
          item.id === app.id
            ? { ...item, preference: { ...item.preference, home: nextHome } }
            : item
        )
      );
      toast.success(nextHome ? t('apps.pinHome') : t('common.save'));
    } catch (err) {
      toast.error(String(err));
    }
  }

  async function persistOrder(nextList: AppPackage[]) {
    setApps(nextList);
    try {
      await api.put('/apps/order', {
        items: nextList.map((item, idx) => ({ package: item.id, position: idx + 1 })),
      });
    } catch (err) {
      toast.error(String(err));
    }
  }

  function moveCard(index: number, delta: number) {
    const target = index + delta;
    if (target < 0 || target >= apps.length) return;
    const copy = [...apps];
    const [moved] = copy.splice(index, 1);
    copy.splice(target, 0, moved);
    void persistOrder(copy);
  }

  function handleDrop(targetId: string) {
    if (!isAdmin || !dragId || dragId === targetId) return;
    const from = apps.findIndex((a) => a.id === dragId);
    const to = apps.findIndex((a) => a.id === targetId);
    if (from < 0 || to < 0) return;
    const copy = [...apps];
    const [moved] = copy.splice(from, 1);
    copy.splice(to, 0, moved);
    setDragId(null);
    void persistOrder(copy);
  }

  function actionLabel(act: AppAction) {
    return pickLocalized(act.label, locale, act.id);
  }

  function resetDialog() {
    setPendingAction(null);
    setFormValues({});
    setFormError('');
    setRunningActionId(null);
  }

  function closeDialog() {
    resetDialog();
    setSelected(null);
  }

  function handleDialogOpenChange(open: boolean) {
    if (open) return;
    // Keep the dialog open while a queued task is being polled so the result
    // can be shown and the list refreshed in place.
    if (submitting) return;
    closeDialog();
  }

  async function runAction(pkgId: string, act: AppAction, params?: Record<string, string>) {
    if (!isAdmin || submitting) return;
    setRunningActionId(act.id);
    setFormError('');
    try {
      const payload: { package: string; action: string; params?: Record<string, string> } = {
        package: pkgId,
        action: act.id,
      };
      if (params && Object.keys(params).length > 0) payload.params = params;
      const queued = await api.post<{ id: number; status: string }>('/tasks/run', payload);
      if (!aliveRef.current) return;
      toast(t('apps.actionQueued'));
      const outcome = await waitForTask(queued.id, () => !aliveRef.current);
      if (!aliveRef.current || outcome === 'cancelled') return;
      if (outcome === 'success') {
        toast.success(t('apps.actionSuccess'));
      } else {
        // `failed`, an unexpected terminal status, or a polling timeout.
        toast.error(t('apps.actionFailed'));
      }
      if (!aliveRef.current) return;
      await loadApps();
      if (!aliveRef.current) return;
      closeDialog();
    } catch (err) {
      if (aliveRef.current) toast.error(String(err));
    } finally {
      if (aliveRef.current) setRunningActionId(null);
    }
  }

  function handleActionClick(act: AppAction) {
    if (!isAdmin || submitting || !selected) return;
    const fields = act.fields ?? [];
    if (fields.length === 0) {
      // Actions without a parameter form stay one-click.
      if (act.destructive && !window.confirm(actionLabel(act))) return;
      void runAction(selected.id, act);
      return;
    }
    const initial: Record<string, string> = {};
    for (const field of fields) {
      let initialValue = field.default ?? '';
      if (!initialValue && field.required) {
        const options = actionFieldOptions(selected, field);
        if (field.version_default) {
          initialValue = selected.versions?.[0] || selected.version;
        } else if (field.type === 'select' && options.length > 0) {
          initialValue = options[0];
        }
      }
      initial[field.key] = initialValue;
    }
    setFormValues(initial);
    setFormError('');
    setPendingAction(act);
  }

  function setFieldValue(key: string, value: string) {
    setFormValues((prev) => ({ ...prev, [key]: value }));
    setFormError('');
  }

  function handleSubmitForm(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!selected || !pendingAction || !isAdmin || submitting) return;
    const fields = pendingAction.fields ?? [];
    const missing = fields.filter(
      (field) => field.required && !(formValues[field.key] ?? '').trim()
    );
    if (missing.length > 0) {
      const names = missing.map((field) => pickLocalized(field.label, locale, field.key));
      const prefix = REQUIRED_FIELD_MESSAGES[locale] ?? REQUIRED_FIELD_MESSAGES['zh-CN'];
      setFormError(`${prefix}: ${names.join(', ')}`);
      return;
    }
    if (pendingAction.destructive && !window.confirm(actionLabel(pendingAction))) return;
    const params: Record<string, string> = {};
    for (const field of fields) params[field.key] = formValues[field.key] ?? '';
    void runAction(selected.id, pendingAction, params);
  }

  return (
    <div className="space-y-[var(--ar-grid-gap)]">
      {/* Toolbar */}
      <Card>
        <CardContent className="pt-[var(--ar-card-pad)] space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="ar-segmented">
              <button
                type="button"
                data-active={tab === 'all'}
                onClick={() => setTab('all')}
                className="ar-segmented-btn"
              >
                {t('apps.all')} ({apps.length})
              </button>
              <button
                type="button"
                data-active={tab === 'installed'}
                onClick={() => setTab('installed')}
                className="ar-segmented-btn"
              >
                {t('apps.installed')} ({apps.filter((a) => a.installed).length})
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative w-[220px] sm:w-[260px]">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ar-text-muted)]" />
                <Input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={t('apps.searchPlaceholder')}
                  className="pl-9"
                />
              </div>
              <Button
                variant={sortActive ? 'default' : 'outline'}
                disabled={!isAdmin}
                title={!isAdmin ? t('apps.adminOnly') : undefined}
                onClick={() => setSortMode((v) => !v)}
              >
                <GripVertical className="h-4 w-4" />
                {sortActive ? t('apps.sortDone') : t('apps.sortMode')}
              </Button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {groups.map((g) => (
              <button
                key={g}
                type="button"
                onClick={() => setGroup(g)}
                className={`rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors cursor-pointer ${
                  group === g
                    ? 'bg-[var(--ar-accent)] text-white'
                    : 'bg-[var(--ar-surface-subtle)] text-[var(--ar-text-secondary)] hover:bg-[var(--ar-surface-hover)]'
                }`}
              >
                {g === 'all' ? t('apps.all') : g}
              </button>
            ))}
          </div>

          {sortActive && (
            <div className="rounded-[var(--ar-radius-sm)] border border-[var(--ar-accent)]/30 bg-[var(--ar-accent-soft)] px-3 py-2 text-[var(--ar-fs-xs)] text-[var(--ar-accent)]">
              {t('apps.sortHint')}
            </div>
          )}
        </CardContent>
      </Card>

      {!isAdmin && (
        <div className="rounded-[var(--ar-radius-sm)] border border-[var(--ar-warn)]/30 bg-[var(--ar-warn-soft)] px-3 py-2 text-[var(--ar-fs-xs)] text-[var(--ar-text-secondary)]">
          {t('apps.adminOnly')}
        </div>
      )}

      {/* App Cards Grid */}
      {filtered.length === 0 ? (
        <Card>
          <CardContent className="py-14 text-center text-[var(--ar-fs-sm)] text-[var(--ar-text-muted)]">
            {t('common.empty')}
          </CardContent>
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-[var(--ar-grid-gap)] md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
          {filtered.map((app) => {
            const desc =
              app.description?.[locale] || app.description?.['zh-CN'] || app.description?.en || '';
            const globalIndex = apps.findIndex((a) => a.id === app.id);

            return (
              <Card
                key={app.id}
                draggable={sortActive}
                onDragStart={() => {
                  if (sortActive) setDragId(app.id);
                }}
                onDragOver={(e) => {
                  if (sortActive) e.preventDefault();
                }}
                onDrop={() => handleDrop(app.id)}
                className={`flex flex-col justify-between p-[var(--ar-card-pad)] ${
                  sortActive ? 'cursor-grab border-dashed hover:border-[var(--ar-accent)]' : ''
                }`}
              >
                <div>
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-3">
                      {app.has_logo ? (
                        <img
                          src={apiUrl(`/apps/${app.id}/logo`)}
                          alt={app.name}
                          className="h-10 w-10 rounded-lg border border-[var(--ar-border)] bg-[var(--ar-surface-subtle)] p-1 object-contain shrink-0"
                        />
                      ) : (
                        <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-[var(--ar-border)] bg-[var(--ar-surface-subtle)] text-[var(--ar-accent)] shrink-0">
                          <Store className="h-5 w-5" />
                        </div>
                      )}
                      <div className="min-w-0">
                        <div className="truncate text-[15px] font-semibold text-[var(--ar-text)]">
                          {app.name}
                        </div>
                        <div className="mt-0.5 flex items-center gap-1.5">
                          <span className="font-mono-num text-[12px] text-[var(--ar-text-muted)]">
                            v{app.version}
                          </span>
                          <Badge variant="secondary">{app.group}</Badge>
                        </div>
                      </div>
                    </div>

                    {app.installed && <Badge variant="success">{t('apps.installed')}</Badge>}
                  </div>

                  <p className="mt-3 line-clamp-2 min-h-[40px] text-[var(--ar-fs-sm)] text-[var(--ar-text-secondary)]">
                    {desc || app.id}
                  </p>
                </div>

                <div className="mt-4 flex items-center justify-between gap-2 border-t border-[var(--ar-border)] pt-3">
                  {sortActive ? (
                    <div className="flex items-center gap-1.5">
                      <Button
                        variant="outline"
                        size="icon-sm"
                        onClick={() => moveCard(globalIndex, -1)}
                        disabled={globalIndex <= 0}
                      >
                        <ArrowUp className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        variant="outline"
                        size="icon-sm"
                        onClick={() => moveCard(globalIndex, 1)}
                        disabled={globalIndex >= apps.length - 1}
                      >
                        <ArrowDown className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  ) : app.installed ? (
                    <label
                      className={`inline-flex items-center gap-2 text-[12px] text-[var(--ar-text-secondary)] ${
                        isAdmin ? 'cursor-pointer' : 'cursor-default'
                      }`}
                      title={!isAdmin ? t('apps.adminOnly') : undefined}
                    >
                      <Home className="h-3.5 w-3.5 text-[var(--ar-text-muted)]" />
                      <span>{t('apps.pinHome')}</span>
                      <Switch
                        checked={app.preference.home}
                        disabled={!isAdmin}
                        onCheckedChange={(v) => {
                          if (isAdmin) void toggleHome(app, v);
                        }}
                      />
                    </label>
                  ) : (
                    <span className="text-[12px] text-[var(--ar-text-muted)]">{app.kind}</span>
                  )}

                  <Button
                    size="sm"
                    variant={app.installed ? 'outline' : 'default'}
                    disabled={!isAdmin}
                    title={!isAdmin ? t('apps.adminOnly') : undefined}
                    onClick={() => setSelected(app)}
                  >
                    <Play className="h-3.5 w-3.5" />
                    {app.installed ? t('apps.manage') : t('apps.install')}
                  </Button>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {/* App Action Dialog */}
      <Dialog open={!!selected} onOpenChange={handleDialogOpenChange}>
        <DialogContent>
          {selected && (
            <>
              <DialogHeader>
                <DialogTitle>{selected.name}</DialogTitle>
                <DialogDescription>
                  {selected.id} · v{selected.version} · {selected.group}
                </DialogDescription>
              </DialogHeader>
              <p className="text-[var(--ar-fs-sm)] text-[var(--ar-text-secondary)]">
                {selected.description?.[locale] ||
                  selected.description?.['zh-CN'] ||
                  selected.description?.en}
              </p>

              {pendingAction ? (
                <form onSubmit={handleSubmitForm} noValidate className="mt-4 space-y-4">
                  <div className="text-[var(--ar-fs-sm)] font-medium text-[var(--ar-text)]">
                    {actionLabel(pendingAction)}
                    <span className="ml-1.5 text-[12px] font-normal text-[var(--ar-text-muted)]">
                      · {t('apps.actionParams')}
                    </span>
                  </div>
                  <div className="space-y-3">
                    {(pendingAction.fields ?? []).map((field) => {
                      const inputId = 'app-action-field-' + field.key;
                      const fieldLabel = pickLocalized(field.label, locale, field.key);
                      const hint = field.hint ? pickLocalized(field.hint, locale, field.key) : '';
                      const value = formValues[field.key] ?? '';
                      const options = actionFieldOptions(selected, field);
                      const useSelect = field.type === 'select' && options.length > 0;
                      return (
                        <div key={field.key} className="space-y-1.5">
                          <label
                            htmlFor={inputId}
                            className="block text-[12px] font-medium text-[var(--ar-text-secondary)]"
                          >
                            {fieldLabel}
                            {field.required && (
                              <span className="ml-0.5 text-[var(--ar-danger)]" aria-hidden="true">
                                *
                              </span>
                            )}
                          </label>
                          {useSelect ? (
                            <select
                              id={inputId}
                              value={value}
                              required={field.required}
                              disabled={submitting}
                              onChange={(e) => setFieldValue(field.key, e.target.value)}
                              className="h-[var(--ar-ctrl-h)] w-full rounded-[var(--ar-radius-sm)] border border-[var(--ar-border)] bg-[var(--ar-surface)] px-3 text-[var(--ar-fs-sm)] text-[var(--ar-text)] transition-colors focus:border-[var(--ar-accent)] focus:outline-none focus:ring-2 focus:ring-[var(--ar-accent-ring)] disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              <option value="">—</option>
                              {value !== '' && !options.includes(value) && (
                                <option value={value}>{value}</option>
                              )}
                              {options.map((opt) => (
                                <option key={opt} value={opt}>
                                  {opt}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <Input
                              id={inputId}
                              type={field.type === 'password' ? 'password' : 'text'}
                              value={value}
                              required={field.required}
                              disabled={submitting}
                              autoComplete={field.type === 'password' ? 'new-password' : 'off'}
                              onChange={(e) => setFieldValue(field.key, e.target.value)}
                            />
                          )}
                          {hint && (
                            <p className="text-[11px] leading-relaxed text-[var(--ar-text-muted)]">
                              {hint}
                            </p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                  {formError && (
                    <p role="alert" className="text-[12px] text-[var(--ar-danger)]">
                      {formError}
                    </p>
                  )}
                  <DialogFooter>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={submitting}
                      onClick={() => {
                        setPendingAction(null);
                        setFormValues({});
                        setFormError('');
                      }}
                    >
                      {t('common.cancel')}
                    </Button>
                    <Button type="submit" disabled={submitting}>
                      {submitting ? t('apps.actionRunning') : t('apps.actionRun')}
                    </Button>
                  </DialogFooter>
                </form>
              ) : (
                <>
                  <div className="mt-4 flex flex-wrap gap-2">
                    {(selected.actions.length > 0
                      ? selected.actions
                      : [{ id: 'install', destructive: false, label: {} }]
                    ).map((act) => (
                      <Button
                        key={act.id}
                        variant={act.destructive ? 'destructive' : 'default'}
                        size="sm"
                        disabled={!isAdmin || submitting}
                        title={!isAdmin ? t('apps.adminOnly') : undefined}
                        onClick={() => handleActionClick(act)}
                      >
                        {runningActionId === act.id
                          ? t('apps.actionRunning')
                          : actionLabel(act)}
                      </Button>
                    ))}
                  </div>
                  {!isAdmin && (
                    <p className="mt-2 text-[12px] text-[var(--ar-text-muted)]">
                      {t('apps.adminOnly')}
                    </p>
                  )}
                  <DialogFooter>
                    <Button variant="outline" disabled={submitting} onClick={closeDialog}>
                      {t('common.close')}
                    </Button>
                  </DialogFooter>
                </>
              )}
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
