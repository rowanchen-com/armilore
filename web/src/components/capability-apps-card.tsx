import { useCallback, useEffect, useState } from 'react';
import { Plus, SlidersHorizontal as Settings2 } from '@phosphor-icons/react';
import { toast } from 'sonner';

import { AppInstallDrawer } from '@/components/apps/app-install-drawer';
import { AppManageDrawer } from '@/components/apps/app-manage-drawer';
import { AppParamsDrawer } from '@/components/apps/app-params-drawer';
import { AppUninstallDialog } from '@/components/apps/app-uninstall-dialog';
import { AppUpgradeDrawer } from '@/components/apps/app-upgrade-drawer';
import { NativeAppWorkbench } from '@/components/apps/native-app-workbench';
import { TaskLogDrawer } from '@/components/apps/task-log-drawer';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { useAuth } from '@/hooks/use-auth';
import { useI18n } from '@/hooks/use-i18n';
import { api, apiUrl, errorMessage } from '@/lib/api';
import {
  isMultiInstallApp,
  pickLocalized,
  type AppPackage,
  type HostLimits,
  type InstalledAppInstance,
  type StoreSettings,
} from '@/lib/app-catalog';

interface CapabilityAppsCardProps {
  title: string;
  /** App Store package groups to list, e.g. `['runtime', 'language']`. */
  groups: readonly string[];
}

/**
 * App Store packages for Runtimes and Databases pages.
 * Shares the exact same Deep Native Workbench & multi-instance Install/Upgrade/Uninstall drawers as App Store.
 */
export function CapabilityAppsCard({ title, groups }: CapabilityAppsCardProps) {
  const { locale, t } = useI18n();
  const { isAdmin } = useAuth();
  const [packages, setPackages] = useState<AppPackage[]>([]);
  const [installed, setInstalled] = useState<InstalledAppInstance[]>([]);
  const [storeSettings, setStoreSettings] = useState<StoreSettings | undefined>(undefined);
  const [hostLimits, setHostLimits] = useState<HostLimits | null>(null);

  const [installId, setInstallId] = useState<string | null>(null);
  const [workbenchInstallId, setWorkbenchInstallId] = useState<number | null>(null);
  const [manageInstallId, setManageInstallId] = useState<number | null>(null);
  const [paramsInstallId, setParamsInstallId] = useState<number | null>(null);
  const [upgradeInstallId, setUpgradeInstallId] = useState<number | null>(null);
  const [uninstallInstallId, setUninstallInstallId] = useState<number | null>(null);
  const [activeTask, setActiveTask] = useState<{ id: number; title: string } | null>(null);

  const apps = packages.filter((a) => groups.includes(a.group));
  const pkgById = (id: string | null) => (id ? (packages.find((a) => a.id === id) ?? null) : null);
  const instById = (id: number | null) =>
    id != null ? (installed.find((i) => i.install_id === id) ?? null) : null;

  const load = useCallback(
    () =>
      Promise.all([
        api.get<AppPackage[]>('/apps').catch(() => [] as AppPackage[]),
        api.get<InstalledAppInstance[]>('/apps/installed'),
      ])
        .then(([pkgList, instList]) => {
          setPackages(pkgList || []);
          setInstalled(instList || []);
        })
        .catch((err: unknown) => {
          toast.error(errorMessage(err));
        }),
    [],
  );

  useEffect(() => {
    void load();
    api
      .get<HostLimits>('/apps/host-limits', true)
      .then((res) => setHostLimits(res))
      .catch(() => {});
    api
      .get<StoreSettings>('/apps/settings', true)
      .then((res) => setStoreSettings(res))
      .catch(() => {});
  }, [load]);

  const activeWorkbenchInst = instById(workbenchInstallId);
  const activeManageInst = instById(manageInstallId);
  const activeParamsInst = instById(paramsInstallId);
  const activeUpgradeInst = instById(upgradeInstallId);
  const activeUninstallInst = instById(uninstallInstallId);

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>{title}</CardTitle>
        </CardHeader>
        <CardContent>
          {!isAdmin && (
            <Alert variant="warning" className="mb-3 text-xs text-subtle-foreground">
              <AlertDescription>{t('apps.adminOnly')}</AlertDescription>
            </Alert>
          )}
          {apps.length === 0 ? (
            <div className="py-8 text-center text-sm text-muted-foreground">
              {t('common.empty')}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2 xl:grid-cols-3">
              {apps.map((a) => {
                const inst = installed.find((i) => i.package === a.id);
                const multi = isMultiInstallApp(a);
                const versionText =
                  a.installed && !a.actual
                    ? t('apps.unknownVersion')
                    : `v${a.actual || a.version}`;
                return (
                  <div
                    key={a.id}
                    className="flex flex-col justify-between gap-3 rounded-[10px] border border-border bg-card p-4 transition-[border-color,background-color,box-shadow] duration-150 hover:border-primary/50 hover:bg-muted/35 hover:ring-2 hover:ring-primary/12"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex min-w-0 items-center gap-3">
                        {a.has_logo && (
                          <div className="flex size-12 shrink-0 items-center justify-center rounded-[11px] bg-muted/65 p-1.5 dark:bg-white/94">
                            <img
                              src={apiUrl(`/apps/${a.id}/logo?v=2`)}
                              alt={a.name}
                              loading="lazy"
                              className="size-full object-contain"
                            />
                          </div>
                        )}
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="truncate font-semibold text-foreground">{a.name}</span>
                            {a.installed && (
                              <Badge variant="success">
                                {multi && a.installed_count > 1
                                  ? t('apps.installedCount', { count: a.installed_count })
                                  : t('apps.installed')}
                              </Badge>
                            )}
                          </div>
                          <div className="mt-0.5 font-mono text-xs text-muted-foreground tabular-nums">
                            {versionText}
                          </div>
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        {a.installed && inst ? (
                          <>
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={!isAdmin}
                              title={!isAdmin ? t('apps.adminOnly') : undefined}
                              onClick={() => {
                                if (inst.deep_manage) setWorkbenchInstallId(inst.install_id);
                                else setManageInstallId(inst.install_id);
                              }}
                            >
                              {inst.deep_manage && <Settings2 className="size-3.5" />}
                              {inst.deep_manage ? t('apps.settings') : t('apps.manage')}
                            </Button>
                            {multi && (
                              <Button
                                size="icon-sm"
                                variant="outline"
                                disabled={!isAdmin}
                                title={t('apps.installNew')}
                                onClick={() => setInstallId(a.id)}
                              >
                                <Plus weight="bold" className="size-3.5" />
                              </Button>
                            )}
                          </>
                        ) : (
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={!isAdmin}
                            title={!isAdmin ? t('apps.adminOnly') : undefined}
                            onClick={() => setInstallId(a.id)}
                          >
                            {t('apps.install')}
                          </Button>
                        )}
                      </div>
                    </div>
                    <p className="line-clamp-2 min-h-[36px] text-xs leading-relaxed text-subtle-foreground">
                      {pickLocalized(a.description, locale, a.id)}
                    </p>
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      <AppInstallDrawer
        app={pkgById(installId)}
        allApps={packages}
        installedInstances={installed}
        storeSettings={storeSettings}
        hostLimits={hostLimits}
        onClose={() => setInstallId(null)}
        onSwitchApp={(target) => setInstallId(target.id)}
        onTaskStarted={(id, titleText) => {
          void load();
          setActiveTask({ id, title: titleText });
        }}
      />

      <NativeAppWorkbench
        instances={installed}
        instance={activeWorkbenchInst}
        pkg={pkgById(activeWorkbenchInst?.package ?? null)}
        hostLimits={hostLimits}
        onClose={() => setWorkbenchInstallId(null)}
        onUpdated={load}
        onOpenUpgrade={(inst) => setUpgradeInstallId(inst.install_id)}
        onOpenUninstall={(inst) => setUninstallInstallId(inst.install_id)}
      />

      <AppManageDrawer
        instance={activeManageInst}
        pkg={pkgById(activeManageInst?.package ?? null)}
        hostLimits={hostLimits}
        onClose={() => setManageInstallId(null)}
        onUpdated={load}
        onOpenParams={(inst) => setParamsInstallId(inst.install_id)}
        onOpenUpgrade={(inst) => setUpgradeInstallId(inst.install_id)}
        onOpenUninstall={(inst) => setUninstallInstallId(inst.install_id)}
      />

      <AppParamsDrawer
        instance={activeParamsInst}
        pkg={pkgById(activeParamsInst?.package ?? null)}
        hostLimits={hostLimits}
        onClose={() => setParamsInstallId(null)}
        onUpdated={load}
        onTaskStarted={(id, titleText) => {
          void load();
          setActiveTask({ id, title: titleText });
        }}
      />

      <AppUpgradeDrawer
        instance={activeUpgradeInst}
        pkg={pkgById(activeUpgradeInst?.package ?? null)}
        storeSettings={storeSettings}
        onClose={() => setUpgradeInstallId(null)}
        onTaskStarted={(id, titleText) => {
          void load();
          setActiveTask({ id, title: titleText });
        }}
      />

      <AppUninstallDialog
        instance={activeUninstallInst}
        pkg={pkgById(activeUninstallInst?.package ?? null)}
        storeSettings={storeSettings}
        onClose={() => setUninstallInstallId(null)}
        onTaskStarted={(id, titleText) => {
          void load();
          setActiveTask({ id, title: titleText });
        }}
      />

      <TaskLogDrawer
        taskId={activeTask?.id ?? null}
        title={activeTask?.title}
        onClose={() => {
          setActiveTask(null);
          void load();
        }}
        onCompleted={() => {
          void load();
        }}
      />
    </>
  );
}
