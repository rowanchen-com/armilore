import { useCallback, useEffect, useId, useMemo, useRef, useState, type SubmitEvent } from 'react';
import { ArrowDown, ArrowUp, GripVertical, Home, Play, Search, Store } from 'lucide-react';
import { useSearchParams } from 'react-router';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/async-button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import type { ConfirmOptions } from '@/contexts/confirm-context';
import { useAuth } from '@/hooks/use-auth';
import { useConfirm } from '@/hooks/use-confirm';
import { useI18n } from '@/hooks/use-i18n';
import { api, apiUrl, errorMessage } from '@/lib/api';
import {
  actionFieldOptions,
  pickLocalized,
  waitForTask,
  type AppAction,
  type AppPackage,
} from '@/lib/app-catalog';
import { cn } from '@/lib/utils';

type AppsTab = 'all' | 'installed';

export function AppsPage() {
  const { locale, t } = useI18n();
  const { isAdmin } = useAuth();
  const confirm = useConfirm();
  const [searchParams] = useSearchParams();
  const fieldIdPrefix = useId();
  const aliveRef = useRef(true);
  const focusedCardRef = useRef<HTMLDivElement | null>(null);
  const [apps, setApps] = useState<AppPackage[]>([]);
  const [tab, setTab] = useState<AppsTab>('all');
  const [group, setGroup] = useState('all');
  const [query, setQuery] = useState('');
  const [sortMode, setSortMode] = useState(false);
  const [dragId, setDragId] = useState<string | null>(null);
  const [selected, setSelected] = useState<AppPackage | null>(null);
  const [pendingAction, setPendingAction] = useState<AppAction | null>(null);
  const [formValues, setFormValues] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState('');
  const [runningActionId, setRunningActionId] = useState<string | null>(null);
  const [homePendingId, setHomePendingId] = useState<string | null>(null);
  const [savingOrder, setSavingOrder] = useState(false);
  const [openedFocusId, setOpenedFocusId] = useState<string | null>(null);
  const submitting = runningActionId !== null;
  const sortActive = sortMode && isAdmin;

  // `/apps?focus=<id>` (the dashboard's quick apps) highlights that app's card.
  const focusParam = searchParams.get('focus');
  const focusedApp = focusParam ? apps.find((a) => a.id === focusParam) : undefined;
  const focusedId = focusedApp?.id;
  // Admins also get its dialog, opened once per link as soon as the list has loaded.
  if (focusedApp && openedFocusId !== focusedApp.id) {
    setOpenedFocusId(focusedApp.id);
    if (isAdmin) setSelected(focusedApp);
  }

  useEffect(() => {
    if (focusedId) focusedCardRef.current?.scrollIntoView({ block: 'center' });
  }, [focusedId]);

  const loadApps = useCallback(
    () =>
      api
        .get<AppPackage[]>('/apps')
        .then((list) => setApps(list || []))
        .catch((err: unknown) => {
          toast.error(errorMessage(err));
        }),
    [],
  );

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
    if (!app.installed || !isAdmin || homePendingId) return;
    setHomePendingId(app.id);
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
            : item,
        ),
      );
      toast.success(nextHome ? t('apps.pinHome') : t('common.save'));
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setHomePendingId(null);
    }
  }

  /** Saves the new order. Moves wait for the save, so requests cannot reach the server out of order. */
  async function persistOrder(nextList: AppPackage[]) {
    setApps(nextList);
    setSavingOrder(true);
    try {
      await api.put('/apps/order', {
        items: nextList.map((item, idx) => ({ package: item.id, position: idx + 1 })),
      });
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSavingOrder(false);
    }
  }

  function moveCard(index: number, delta: number) {
    const target = index + delta;
    if (savingOrder || target < 0 || target >= apps.length) return;
    const copy = [...apps];
    const [moved] = copy.splice(index, 1);
    copy.splice(target, 0, moved);
    void persistOrder(copy);
  }

  function handleDrop(targetId: string) {
    if (!isAdmin || savingOrder || !dragId || dragId === targetId) return;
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

  function destructiveConfirm(app: AppPackage, act: AppAction): ConfirmOptions {
    const label = actionLabel(act);
    return {
      title: t('apps.confirmTitle', { action: label, app: app.name }),
      description: t('apps.confirmDestructive'),
      confirmText: label,
      destructive: true,
    };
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
      if (aliveRef.current) toast.error(errorMessage(err));
    } finally {
      if (aliveRef.current) setRunningActionId(null);
    }
  }

  async function handleActionClick(act: AppAction) {
    if (!isAdmin || submitting || !selected) return;
    const fields = act.fields ?? [];
    if (fields.length === 0) {
      // Actions without a parameter form stay one-click; the button confirms destructive ones.
      await runAction(selected.id, act);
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

  async function handleSubmitForm(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!selected || !pendingAction || !isAdmin || submitting) return;
    const fields = pendingAction.fields ?? [];
    const missing = fields.filter(
      (field) => field.required && !(formValues[field.key] ?? '').trim(),
    );
    if (missing.length > 0) {
      const names = missing.map((field) => pickLocalized(field.label, locale, field.key));
      setFormError(t('apps.requiredFields', { fields: names.join(', ') }));
      return;
    }
    if (
      pendingAction.destructive &&
      !(await confirm(destructiveConfirm(selected, pendingAction)))
    ) {
      return;
    }
    const params: Record<string, string> = {};
    for (const field of fields) params[field.key] = formValues[field.key] ?? '';
    await runAction(selected.id, pendingAction, params);
  }

  return (
    <div className="space-y-grid">
      <Card>
        <CardContent className="space-y-3 pt-card">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Tabs
              value={tab}
              onValueChange={(value) => setTab(value === 'installed' ? 'installed' : 'all')}
            >
              <TabsList>
                <TabsTrigger value="all">
                  {t('apps.all')} ({apps.length})
                </TabsTrigger>
                <TabsTrigger value="installed">
                  {t('apps.installed')} ({apps.filter((a) => a.installed).length})
                </TabsTrigger>
              </TabsList>
            </Tabs>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative w-[220px] sm:w-[260px]">
                <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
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
                aria-busy={savingOrder || undefined}
                title={!isAdmin ? t('apps.adminOnly') : undefined}
                onClick={() => setSortMode((v) => !v)}
              >
                {savingOrder ? <Spinner /> : <GripVertical />}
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
                className={cn(
                  'cursor-pointer rounded-sm px-2.5 py-1 text-xs font-medium transition-colors',
                  group === g
                    ? 'bg-primary text-white'
                    : 'bg-muted text-subtle-foreground hover:bg-accent',
                )}
              >
                {g === 'all' ? t('apps.all') : g}
              </button>
            ))}
          </div>

          {sortActive && (
            <Alert variant="info" className="text-xs">
              <AlertDescription>{t('apps.sortHint')}</AlertDescription>
            </Alert>
          )}
        </CardContent>
      </Card>

      {!isAdmin && (
        <Alert variant="warning" className="text-xs text-subtle-foreground">
          <AlertDescription>{t('apps.adminOnly')}</AlertDescription>
        </Alert>
      )}

      {filtered.length === 0 ? (
        <Card>
          <CardContent className="py-14 text-center text-sm text-muted-foreground">
            {t('common.empty')}
          </CardContent>
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-grid md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
          {filtered.map((app) => {
            const desc =
              app.description?.[locale] || app.description?.['zh-CN'] || app.description?.en || '';
            const globalIndex = apps.findIndex((a) => a.id === app.id);
            const focused = app.id === focusedId;

            return (
              <Card
                key={app.id}
                ref={focused ? focusedCardRef : undefined}
                draggable={sortActive && !savingOrder}
                onDragStart={() => {
                  if (sortActive) setDragId(app.id);
                }}
                onDragOver={(e) => {
                  if (sortActive) e.preventDefault();
                }}
                onDrop={() => handleDrop(app.id)}
                className={cn(
                  'flex flex-col justify-between p-card',
                  sortActive && 'cursor-grab border-dashed hover:border-primary',
                  focused && 'border-primary ring-[3px] ring-primary/20',
                )}
              >
                <div>
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-3">
                      {app.has_logo ? (
                        <img
                          src={apiUrl(`/apps/${app.id}/logo`)}
                          alt={app.name}
                          className="size-10 shrink-0 rounded-md border bg-muted object-contain p-1"
                        />
                      ) : (
                        <div className="flex size-10 shrink-0 items-center justify-center rounded-md border bg-muted text-primary">
                          <Store className="size-5" />
                        </div>
                      )}
                      <div className="min-w-0">
                        <div className="truncate text-[15px] font-semibold text-foreground">
                          {app.name}
                        </div>
                        <div className="mt-0.5 flex items-center gap-1.5">
                          <span className="font-mono text-xs text-muted-foreground tabular-nums">
                            v{app.version}
                          </span>
                          <Badge variant="secondary">{app.group}</Badge>
                        </div>
                      </div>
                    </div>

                    {app.installed && <Badge variant="success">{t('apps.installed')}</Badge>}
                  </div>

                  <p className="mt-3 line-clamp-2 min-h-[40px] text-sm text-subtle-foreground">
                    {desc || app.id}
                  </p>
                </div>

                <div className="mt-4 flex items-center justify-between gap-2 border-t pt-3">
                  {sortActive ? (
                    <div className="flex items-center gap-1.5">
                      <Button
                        variant="outline"
                        size="icon-sm"
                        onClick={() => moveCard(globalIndex, -1)}
                        disabled={savingOrder || globalIndex <= 0}
                      >
                        <ArrowUp className="size-3.5" />
                      </Button>
                      <Button
                        variant="outline"
                        size="icon-sm"
                        onClick={() => moveCard(globalIndex, 1)}
                        disabled={savingOrder || globalIndex >= apps.length - 1}
                      >
                        <ArrowDown className="size-3.5" />
                      </Button>
                    </div>
                  ) : app.installed ? (
                    <Label
                      className={cn(
                        'inline-flex text-xs font-normal text-subtle-foreground',
                        isAdmin ? 'cursor-pointer' : 'cursor-default',
                      )}
                      title={!isAdmin ? t('apps.adminOnly') : undefined}
                    >
                      <Home className="size-3.5 text-muted-foreground" />
                      <span>{t('apps.pinHome')}</span>
                      <Switch
                        checked={app.preference.home}
                        disabled={!isAdmin || homePendingId !== null}
                        aria-busy={homePendingId === app.id || undefined}
                        onCheckedChange={(v) => {
                          if (isAdmin) void toggleHome(app, v);
                        }}
                      />
                      {homePendingId === app.id && (
                        <Spinner className="size-3.5 text-muted-foreground" />
                      )}
                    </Label>
                  ) : (
                    <span className="text-xs text-muted-foreground">{app.kind}</span>
                  )}

                  <Button
                    size="sm"
                    variant={app.installed ? 'outline' : 'default'}
                    disabled={!isAdmin}
                    title={!isAdmin ? t('apps.adminOnly') : undefined}
                    onClick={() => setSelected(app)}
                  >
                    <Play className="size-3.5" />
                    {app.installed ? t('apps.manage') : t('apps.install')}
                  </Button>
                </div>
              </Card>
            );
          })}
        </div>
      )}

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
              <p className="text-sm text-subtle-foreground">
                {selected.description?.[locale] ||
                  selected.description?.['zh-CN'] ||
                  selected.description?.en}
              </p>

              {pendingAction ? (
                <form
                  onSubmit={(e) => void handleSubmitForm(e)}
                  noValidate
                  className="mt-4 space-y-4"
                >
                  <div className="text-sm font-medium text-foreground">
                    {actionLabel(pendingAction)}
                    <span className="ml-1.5 text-xs font-normal text-muted-foreground">
                      · {t('apps.actionParams')}
                    </span>
                  </div>
                  <div className="space-y-3">
                    {(pendingAction.fields ?? []).map((field) => {
                      const inputId = `${fieldIdPrefix}-${field.key}`;
                      const fieldLabel = pickLocalized(field.label, locale, field.key);
                      const hint = field.hint ? pickLocalized(field.hint, locale, field.key) : '';
                      const value = formValues[field.key] ?? '';
                      const options = actionFieldOptions(selected, field);
                      const useSelect = field.type === 'select' && options.length > 0;
                      return (
                        <div key={field.key} className="space-y-1.5">
                          <Label htmlFor={inputId} className="block text-xs text-subtle-foreground">
                            {fieldLabel}
                            {field.required && (
                              <span className="ml-0.5 text-destructive" aria-hidden="true">
                                *
                              </span>
                            )}
                          </Label>
                          {useSelect ? (
                            <NativeSelect
                              id={inputId}
                              value={value}
                              required={field.required}
                              disabled={submitting}
                              onChange={(e) => setFieldValue(field.key, e.target.value)}
                            >
                              <NativeSelectOption value="">—</NativeSelectOption>
                              {value !== '' && !options.includes(value) && (
                                <NativeSelectOption value={value}>{value}</NativeSelectOption>
                              )}
                              {options.map((opt) => (
                                <NativeSelectOption key={opt} value={opt}>
                                  {opt}
                                </NativeSelectOption>
                              ))}
                            </NativeSelect>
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
                            <p className="text-2xs leading-relaxed text-muted-foreground">{hint}</p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                  {formError && (
                    <p role="alert" className="text-xs text-destructive">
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
                    <Button type="submit" disabled={submitting} aria-busy={submitting || undefined}>
                      {submitting && <Spinner />}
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
                    ).map((act) => {
                      const running = runningActionId === act.id;
                      const oneClick = (act.fields ?? []).length === 0;
                      return (
                        <AsyncButton
                          key={act.id}
                          variant={act.destructive ? 'destructive' : 'default'}
                          size="sm"
                          disabled={!isAdmin || submitting}
                          title={!isAdmin ? t('apps.adminOnly') : undefined}
                          confirm={
                            act.destructive && oneClick
                              ? destructiveConfirm(selected, act)
                              : undefined
                          }
                          onClick={() => handleActionClick(act)}
                        >
                          {running ? t('apps.actionRunning') : actionLabel(act)}
                        </AsyncButton>
                      );
                    })}
                  </div>
                  {!isAdmin && (
                    <p className="mt-2 text-xs text-muted-foreground">{t('apps.adminOnly')}</p>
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
