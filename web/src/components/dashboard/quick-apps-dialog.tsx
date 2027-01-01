import { useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  DotsSixVertical,
  MagnifyingGlass,
  SquaresFour,
  Storefront,
  X,
} from '@phosphor-icons/react';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { DialogPresence, Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { useI18n } from '@/hooks/use-i18n';
import { api, apiUrl, errorMessage } from '@/lib/api';
import { installationLabel, instanceVersionLabel, isContainerApp } from '@/lib/apps/instances';
import { type InstalledAppInstance } from '@/lib/apps/types';
import { cn } from '@/lib/utils';

export const MAX_QUICK_APPS = 6;

/** Crisp hairline classification tag distinguishing Native Host apps vs Docker Container apps. */
function AppKindTag({ container, label }: { container: boolean; label: string }) {
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center gap-1 rounded-[5px] border bg-card px-1.5 py-[2px] text-xs leading-none font-medium',
        container
          ? 'border-sky-600/25 text-sky-700 dark:border-sky-400/30 dark:bg-sky-500/[0.08] dark:text-sky-300'
          : 'border-amber-700/25 text-amber-800 dark:border-amber-400/30 dark:bg-amber-500/[0.08] dark:text-amber-300',
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          'size-[5px] shrink-0',
          container
            ? 'rounded-[1.5px] bg-sky-500 dark:bg-sky-400'
            : 'rounded-full bg-amber-600 dark:bg-amber-400',
        )}
      />
      {label}
    </span>
  );
}

interface QuickAppsDialogProps {
  open: boolean;
  /** Currently pinned install IDs in their exact dashboard display order. */
  initialIds: number[];
  onClose: () => void;
  onSaved: () => void;
}

export function QuickAppsDialog({ open, initialIds, onClose, onSaved }: QuickAppsDialogProps) {
  return (
    <DialogPresence>
      {open && (
        <QuickAppsDialogBody initialIds={initialIds} onClose={onClose} onSaved={onSaved} />
      )}
    </DialogPresence>
  );
}

function QuickAppsDialogBody({ initialIds, onClose, onSaved }: Omit<QuickAppsDialogProps, 'open'>) {
  const { t } = useI18n();
  const navigate = useNavigate();

  const [installed, setInstalled] = useState<InstalledAppInstance[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [selectedIds, setSelectedIds] = useState<number[]>(() =>
    initialIds.slice(0, MAX_QUICK_APPS),
  );
  const [query, setQuery] = useState('');
  const [dragId, setDragId] = useState<number | null>(null);
  const [dragOverId, setDragOverId] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    api
      .get<InstalledAppInstance[]>('/apps/installed', true)
      .then((list) => {
        if (!active) return;
        const rows = list || [];
        setInstalled(rows);
        setLoadError('');
        setLoaded(true);
        const validSet = new Set(rows.map((r) => r.install_id));
        setSelectedIds((prev) => prev.filter((id) => validSet.has(id)).slice(0, MAX_QUICK_APPS));
      })
      .catch((err: unknown) => {
        if (active) {
          const message = errorMessage(err);
          setLoadError(message);
          toast.error(message);
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [attempt]);

  const byId = useMemo(
    () => new Map(installed.map((item) => [item.install_id, item])),
    [installed],
  );
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);

  const selectedItems = useMemo(
    () =>
      selectedIds
        .map((id) => byId.get(id))
        .filter((item): item is InstalledAppInstance => Boolean(item)),
    [selectedIds, byId],
  );

  const filteredInstalled = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return installed;
    return installed.filter(
      (item) =>
        item.app_name.toLowerCase().includes(q) ||
        item.package.toLowerCase().includes(q) ||
        item.name.toLowerCase().includes(q),
    );
  }, [installed, query]);

  const atLimit = selectedIds.length >= MAX_QUICK_APPS;

  function toggleItem(installId: number) {
    if (saving) return;
    if (selectedSet.has(installId)) {
      setSelectedIds((prev) => prev.filter((id) => id !== installId));
      return;
    }
    if (selectedIds.length >= MAX_QUICK_APPS) {
      toast.warning(t('dash.quickAppsLimitReached', { max: MAX_QUICK_APPS }));
      return;
    }
    setSelectedIds((prev) => [...prev, installId]);
  }

  function clearAll() {
    if (saving) return;
    setSelectedIds([]);
  }

  function moveItem(index: number, delta: number) {
    const target = index + delta;
    if (saving || target < 0 || target >= selectedIds.length) return;
    setSelectedIds((prev) => {
      const next = [...prev];
      const [moved] = next.splice(index, 1);
      next.splice(target, 0, moved);
      return next;
    });
  }

  function handleDropOn(targetId: number) {
    if (saving || dragId == null || dragId === targetId) {
      setDragId(null);
      setDragOverId(null);
      return;
    }
    setSelectedIds((prev) => {
      const from = prev.indexOf(dragId);
      const to = prev.indexOf(targetId);
      if (from < 0 || to < 0) return prev;
      const next = [...prev];
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      return next;
    });
    setDragId(null);
    setDragOverId(null);
  }

  async function handleSave() {
    if (saving || !loaded) return;
    setSaving(true);
    try {
      await api.put('/dashboard/quick-apps', { install_ids: selectedIds });
      toast.success(t('dash.quickAppsSaved'));
      onSaved();
      onClose();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={(next) => !next && !saving && onClose()}>
      <DialogContent
        showCloseButton={false}
        scrollable={false}
        onInteractOutside={(e) => {
          if (saving) e.preventDefault();
        }}
        onEscapeKeyDown={(e) => {
          if (saving) e.preventDefault();
        }}
        className="flex max-h-[82vh] max-w-[740px] flex-col gap-0 overflow-clip rounded-[16px] border border-border bg-card p-0 text-foreground shadow-[0_24px_64px_rgba(15,18,28,0.22)] dark:shadow-[0_24px_64px_rgba(0,0,0,0.65)]"
      >
        {/* Header */}
        <div className="flex shrink-0 items-start gap-3.5 border-b border-border/80 px-6 py-4">
          <div className="flex size-10 shrink-0 items-center justify-center rounded-[10px] border border-border/70 bg-muted/50 text-primary">
            <SquaresFour className="size-5" />
          </div>
          <div className="min-w-0 flex-1 pt-0.5">
            <DialogTitle className="text-title leading-snug font-semibold tracking-[-0.015em] text-foreground">
              {t('dash.quickAppsTitle')}
            </DialogTitle>
            <DialogDescription className="mt-0.5 text-sm leading-relaxed text-muted-foreground">
              {t('dash.quickAppsSubtitle')}
            </DialogDescription>
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            aria-label={t('common.close')}
            className="inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none disabled:pointer-events-none disabled:opacity-45"
          >
            <X weight="bold" className="size-4" />
          </button>
        </div>

        {/* Two-Column Picker + Sortable Preview */}
        {loading ? (
          <div className="flex h-[320px] items-center justify-center gap-2 text-sm text-muted-foreground">
            <Spinner />
            <span>{t('common.loading')}</span>
          </div>
        ) : loadError ? (
          <div className="flex min-h-[320px] items-center justify-center px-6 py-12">
            <Alert variant="destructive" className="max-w-lg">
              <AlertDescription className="flex flex-wrap items-center gap-3">
                <span className="min-w-0 flex-1 break-words">{loadError}</span>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setLoaded(false);
                    setLoading(true);
                    setLoadError('');
                    setAttempt((value) => value + 1);
                  }}
                >
                  {t('common.refresh')}
                </Button>
              </AlertDescription>
            </Alert>
          </div>
        ) : installed.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-3 px-6 py-16 text-center">
            <div className="flex size-12 items-center justify-center rounded-xl bg-muted text-muted-foreground">
              <Storefront className="size-6" />
            </div>
            <div className="text-sm font-medium text-foreground">
              {t('dash.quickAppsNoInstalled')}
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                onClose();
                navigate('/apps');
              }}
            >
              {t('dash.quickAppsGoStore')}
            </Button>
          </div>
        ) : (
          <div className="grid min-h-0 flex-1 grid-cols-1 divide-y divide-border md:grid-cols-2 md:divide-x md:divide-y-0">
            {/* Left Pane: Installed Apps Checklist */}
            <div className="flex min-h-0 flex-col">
              <div className="shrink-0 space-y-2.5 border-b border-border/70 px-4 py-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-foreground">
                    {t('dash.quickAppsInstalled')}
                    <span className="ml-1.5 font-mono text-xs font-normal text-muted-foreground">
                      ({installed.length})
                    </span>
                  </span>
                  <button
                    type="button"
                    disabled={saving || selectedIds.length === 0}
                    onClick={clearAll}
                    className="cursor-pointer rounded px-2 py-0.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
                  >
                    {t('dash.quickAppsClear')}
                  </button>
                </div>
                <div className="relative">
                  <MagnifyingGlass className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder={t('dash.quickAppsSearch')}
                    className="h-8 pl-8 text-sm"
                  />
                </div>
              </div>

              <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto p-3">
                {filteredInstalled.length === 0 ? (
                  <div className="py-10 text-center text-xs text-muted-foreground">
                    {t('common.empty')}
                  </div>
                ) : (
                  filteredInstalled.map((item) => {
                    const checked = selectedSet.has(item.install_id);
                    const blockedByCap = !checked && atLimit;
                    const container = isContainerApp(item);
                    const showSlug = Boolean(item.name && item.name !== item.package);
                    const notRunning = item.service_status !== 'running';
                    const isError = item.service_status === 'error';
                    return (
                      <button
                        key={item.install_id}
                        type="button"
                        disabled={saving}
                        aria-disabled={blockedByCap || undefined}
                        onClick={() => toggleItem(item.install_id)}
                        className={cn(
                          'flex w-full items-center gap-3 rounded-[10px] border px-3 py-2.5 text-left transition-colors',
                          checked
                            ? 'cursor-pointer border-foreground/30 bg-card shadow-[0_1px_2px_rgba(16,18,24,0.05)] dark:border-white/25 dark:bg-white/[0.05] dark:shadow-none'
                            : blockedByCap
                              ? 'cursor-not-allowed border-border/50 bg-muted/25 opacity-50'
                              : 'cursor-pointer border-border/75 bg-card hover:border-border-strong hover:bg-muted/35',
                        )}
                      >
                        <span
                          className={cn(
                            'flex size-[18px] shrink-0 items-center justify-center rounded-[5px] border transition-colors',
                            checked
                              ? 'border-primary bg-primary text-primary-foreground'
                              : 'border-border-strong bg-card',
                          )}
                        >
                          {checked && <Check weight="bold" className="size-3" />}
                        </span>

                        <span className="relative flex size-9 shrink-0 items-center justify-center rounded-[9px] bg-white p-1.5 shadow-2xs ring-1 ring-black/[0.06] dark:bg-[#f4f5f7] dark:ring-white/15">
                          {item.has_logo ? (
                            <img
                              src={apiUrl(`/apps/${item.package}/logo?v=2`)}
                              alt={item.app_name}
                              className="size-full object-contain"
                            />
                          ) : (
                            <Storefront className="size-4 text-slate-800" />
                          )}
                          <span
                            className={cn(
                              'absolute -right-0.5 -bottom-0.5 size-2 rounded-full ring-2 ring-card',
                              isError
                                ? 'bg-destructive'
                                : notRunning
                                  ? 'bg-muted-foreground/50'
                                  : 'bg-emerald-500',
                            )}
                          />
                        </span>

                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-sm font-medium text-foreground">
                              {item.app_name}
                            </span>
                            {showSlug && (
                              <span className="truncate rounded border border-border/80 bg-muted/60 px-1.5 py-0.5 font-mono text-xs leading-none text-muted-foreground">
                                {item.name}
                              </span>
                            )}
                          </div>
                          <div className="mt-1 flex items-center gap-1.5">
                            <AppKindTag container={container} label={installationLabel(item, t)} />
                            <span className="truncate text-xs text-muted-foreground tabular-nums">
                              {instanceVersionLabel(item, t)}
                            </span>
                          </div>
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            </div>

            {/* Right Pane: Ordered Dashboard Preview (Drag-and-Drop + Up/Down) */}
            <div className="flex min-h-0 flex-col bg-muted/15">
              <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/70 px-4 py-3">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold text-foreground">
                    {t('dash.quickAppsSelected')}
                  </span>
                  <span
                    className={cn(
                      'inline-flex h-5 min-w-5 items-center justify-center rounded-full border bg-card px-2 text-xs font-semibold tabular-nums',
                      atLimit
                        ? 'border-amber-500/35 text-amber-700 dark:border-amber-400/30 dark:text-amber-300'
                        : 'border-border text-foreground',
                    )}
                  >
                    {selectedItems.length} / {MAX_QUICK_APPS}
                  </span>
                </div>
                <span className="text-xs text-muted-foreground">{t('dash.quickAppsDragHint')}</span>
              </div>

              <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto p-3">
                {selectedItems.length === 0 ? (
                  <div className="flex h-full min-h-[220px] flex-col items-center justify-center gap-2 rounded-[10px] border border-dashed border-border-strong/80 px-4 text-center text-xs text-muted-foreground">
                    <SquaresFour className="size-7 text-muted-foreground" />
                    <span className="max-w-[210px] leading-relaxed">
                      {t('dash.quickAppsNoneSelected')}
                    </span>
                  </div>
                ) : (
                  selectedItems.map((item, idx) => {
                    const container = isContainerApp(item);
                    const showSlug = Boolean(item.name && item.name !== item.package);
                    const isDragging = dragId === item.install_id;
                    const isDragTarget =
                      dragOverId === item.install_id && dragId !== item.install_id;
                    return (
                      <div
                        key={item.install_id}
                        draggable={!saving}
                        onDragStart={(e) => {
                          setDragId(item.install_id);
                          e.dataTransfer.effectAllowed = 'move';
                        }}
                        onDragOver={(e) => {
                          e.preventDefault();
                          if (dragOverId !== item.install_id) setDragOverId(item.install_id);
                        }}
                        onDragLeave={() => {
                          if (dragOverId === item.install_id) setDragOverId(null);
                        }}
                        onDrop={(e) => {
                          e.preventDefault();
                          handleDropOn(item.install_id);
                        }}
                        onDragEnd={() => {
                          setDragId(null);
                          setDragOverId(null);
                        }}
                        className={cn(
                          'group/sort flex cursor-grab items-center gap-2.5 rounded-[10px] border bg-card px-2.5 py-2 transition-colors active:cursor-grabbing',
                          isDragTarget
                            ? 'border-foreground/50 ring-2 ring-foreground/10'
                            : 'border-border hover:border-border-strong',
                          isDragging && 'opacity-50',
                        )}
                      >
                        <DotsSixVertical
                          weight="regular"
                          className="size-4 shrink-0 text-muted-foreground"
                        />
                        <span className="w-4 shrink-0 text-center text-xs font-medium text-muted-foreground tabular-nums">
                          {idx + 1}
                        </span>

                        <span className="flex size-8 shrink-0 items-center justify-center rounded-[8px] bg-white p-1 shadow-2xs ring-1 ring-black/[0.06] dark:bg-[#f4f5f7] dark:ring-white/15">
                          {item.has_logo ? (
                            <img
                              src={apiUrl(`/apps/${item.package}/logo?v=2`)}
                              alt={item.app_name}
                              className="size-full object-contain"
                            />
                          ) : (
                            <Storefront className="size-4 text-slate-800" />
                          )}
                        </span>

                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-sm font-medium text-foreground">
                              {item.app_name}
                            </span>
                            <AppKindTag container={container} label={installationLabel(item, t)} />
                          </div>
                          {showSlug && (
                            <div className="truncate font-mono text-xs text-muted-foreground">
                              {item.name}
                            </div>
                          )}
                        </div>

                        <div className="flex shrink-0 items-center gap-0.5">
                          <button
                            type="button"
                            disabled={saving || idx === 0}
                            onClick={() => moveItem(idx, -1)}
                            aria-label={t('common.moveUp')}
                            title={t('common.moveUp')}
                            className="inline-flex size-6 cursor-pointer items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-30"
                          >
                            <ArrowUp weight="bold" className="size-3" />
                          </button>
                          <button
                            type="button"
                            disabled={saving || idx === selectedItems.length - 1}
                            onClick={() => moveItem(idx, 1)}
                            aria-label={t('common.moveDown')}
                            title={t('common.moveDown')}
                            className="inline-flex size-6 cursor-pointer items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-30"
                          >
                            <ArrowDown weight="bold" className="size-3" />
                          </button>
                          <button
                            type="button"
                            disabled={saving}
                            onClick={() => toggleItem(item.install_id)}
                            aria-label={t('common.delete')}
                            className="inline-flex size-6 cursor-pointer items-center justify-center rounded text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive disabled:pointer-events-none disabled:opacity-30"
                          >
                            <X weight="bold" className="size-3" />
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>
        )}

        {/* Sticky Footer */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-t border-border/80 bg-muted/20 px-6 py-3.5">
          <span className="text-xs text-muted-foreground tabular-nums">
            {t('dash.quickAppsCount', { count: selectedIds.length, max: MAX_QUICK_APPS })}
            {atLimit && (
              <span className="ml-2 font-medium text-amber-600 dark:text-amber-400">
                · {t('dash.quickAppsAtMax', { max: MAX_QUICK_APPS })}
              </span>
            )}
          </span>
          <div className="flex items-center gap-2">
            <Button type="button" variant="outline" disabled={saving} onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button
              type="button"
              disabled={saving || loading || !loaded}
              onClick={() => void handleSave()}
              aria-busy={saving || undefined}
            >
              {saving && <Spinner />}
              {t('common.save')}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
