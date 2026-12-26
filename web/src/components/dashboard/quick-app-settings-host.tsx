import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';

import { AppManageDrawer } from '@/components/apps/app-manage-drawer';
import { AppParamsDrawer } from '@/components/apps/app-params-drawer';
import { AppUninstallDialog } from '@/components/apps/app-uninstall-dialog';
import { AppUpgradeDrawer } from '@/components/apps/app-upgrade-drawer';
import { NativeAppWorkbench } from '@/components/apps/native-app-workbench';
import { TaskLogDrawer } from '@/components/apps/task-log-drawer';
import { api, errorMessage } from '@/lib/api';
import {
  isContainerApp,
  type AppPackage,
  type HostLimits,
  type InstalledAppInstance,
  type StoreSettings,
} from '@/lib/app-catalog';

const EMPTY_STORE_SETTINGS: StoreSettings = {
  install_allow_port: false,
  upgrade_backup: true,
  upgrade_delete_image: false,
  uninstall_delete_backup: false,
  uninstall_delete_image: false,
  sync_repo_url: '',
  sync_branch: 'main',
  auto_sync_interval_hours: 6,
  last_sync_at: 0,
  last_sync_success_at: 0,
  last_sync_status: 'idle',
  last_sync_commit: '',
  last_sync_message: '',
  last_sync_trigger: '',
  consecutive_failures: 0,
  next_auto_sync_at: 0,
  catalog_path: '',
};

const hostCache = {
  loaded: false,
  apps: [] as AppPackage[],
  installed: [] as InstalledAppInstance[],
  hostLimits: null as HostLimits | null,
  settings: EMPTY_STORE_SETTINGS,
};

async function fetchHostSnapshot() {
  const [pkgList, instList, limitsRes, settingsRes] = await Promise.all([
    api.get<AppPackage[]>('/apps', true).catch(() => [] as AppPackage[]),
    api.get<InstalledAppInstance[]>('/apps/installed', true),
    api.get<HostLimits>('/apps/host-limits', true).catch(() => null),
    api.get<StoreSettings>('/apps/settings', true).catch(() => null),
  ]);
  hostCache.loaded = true;
  hostCache.apps = pkgList || [];
  hostCache.installed = instList || [];
  if (limitsRes) hostCache.hostLimits = limitsRes;
  if (settingsRes) hostCache.settings = settingsRes;
  return {
    apps: hostCache.apps,
    installed: hostCache.installed,
    hostLimits: hostCache.hostLimits,
    settings: hostCache.settings,
  };
}

export interface QuickAppSettingsHostProps {
  installId: number | null;
  onClose: () => void;
  onUpdated: () => void;
  onDetachedTask: (id: number, title: string) => void;
  onLoadingChange?: (loading: boolean) => void;
}

/**
 * Mounts an installed application's own native workbench, container params drawer,
 * or lightweight management drawer directly over the Dashboard so clicking a Quick App
 * opens its settings in place with zero route jump.
 */
export default function QuickAppSettingsHost({
  installId,
  onClose,
  onUpdated,
  onDetachedTask,
  onLoadingChange,
}: QuickAppSettingsHostProps) {
  const [apps, setApps] = useState<AppPackage[]>(() => hostCache.apps);
  const [installed, setInstalled] = useState<InstalledAppInstance[]>(() => hostCache.installed);
  const [hostLimits, setHostLimits] = useState<HostLimits | null>(() => hostCache.hostLimits);
  const [storeSettings, setStoreSettings] = useState<StoreSettings>(() => hostCache.settings);

  const [paramsOverrideId, setParamsOverrideId] = useState<number | null>(null);
  const [upgradeInstallId, setUpgradeInstallId] = useState<number | null>(null);
  const [uninstallInstallId, setUninstallInstallId] = useState<number | null>(null);
  const [activeTask, setActiveTask] = useState<{ id: number; title: string } | null>(null);

  const syncSnapshot = useCallback(async () => {
    const snap = await fetchHostSnapshot();
    setApps(snap.apps);
    setInstalled(snap.installed);
    setHostLimits(snap.hostLimits);
    setStoreSettings(snap.settings);
    return snap.installed;
  }, []);

  useEffect(() => {
    if (installId == null) return;
    let active = true;
    const needsBlockingLoad =
      !hostCache.loaded || !hostCache.installed.some((i) => i.install_id === installId);

    if (needsBlockingLoad) onLoadingChange?.(true);

    fetchHostSnapshot()
      .then((snap) => {
        if (!active) return;
        setApps(snap.apps);
        setInstalled(snap.installed);
        setHostLimits(snap.hostLimits);
        setStoreSettings(snap.settings);
        if (!snap.installed.some((i) => i.install_id === installId)) {
          onClose();
          onUpdated();
        }
      })
      .catch((err: unknown) => {
        if (active) {
          toast.error(errorMessage(err));
          if (needsBlockingLoad) onClose();
        }
      })
      .finally(() => {
        if (active && needsBlockingLoad) onLoadingChange?.(false);
      });

    return () => {
      active = false;
    };
  }, [installId, onClose, onUpdated, onLoadingChange]);

  const handleUpdated = useCallback(async () => {
    try {
      await syncSnapshot();
    } catch {
      // Next refresh retries cleanly.
    }
    onUpdated();
  }, [syncSnapshot, onUpdated]);

  const pkgById = (id: string | null) => (id ? (apps.find((a) => a.id === id) ?? null) : null);
  const instById = (id: number | null) =>
    id != null ? (installed.find((i) => i.install_id === id) ?? null) : null;

  const activeInst = instById(installId);
  const workbenchInst = activeInst && activeInst.deep_manage ? activeInst : null;
  const paramsInst =
    paramsOverrideId != null
      ? instById(paramsOverrideId)
      : activeInst && !activeInst.deep_manage && isContainerApp(activeInst)
        ? activeInst
        : null;
  const manageInst =
    activeInst && !activeInst.deep_manage && !isContainerApp(activeInst) ? activeInst : null;

  const upgradeInst = instById(upgradeInstallId);
  const uninstallInst = instById(uninstallInstallId);

  return (
    <>
      <NativeAppWorkbench
        instances={installed}
        instance={workbenchInst}
        pkg={pkgById(workbenchInst?.package ?? null)}
        hostLimits={hostLimits}
        onClose={onClose}
        onUpdated={handleUpdated}
        onOpenUpgrade={(inst) => setUpgradeInstallId(inst.install_id)}
        onOpenUninstall={(inst) => setUninstallInstallId(inst.install_id)}
      />

      <AppParamsDrawer
        instance={paramsInst}
        pkg={pkgById(paramsInst?.package ?? null)}
        hostLimits={hostLimits}
        onClose={() => {
          if (paramsOverrideId != null) {
            setParamsOverrideId(null);
          } else {
            onClose();
          }
        }}
        onUpdated={handleUpdated}
        onTaskStarted={(id, title) => {
          // The primary container drawer has already closed its host at this point.
          if (paramsOverrideId == null) {
            onDetachedTask(id, title);
            return;
          }
          void handleUpdated();
          setActiveTask({ id, title });
        }}
      />

      <AppManageDrawer
        instance={manageInst}
        pkg={pkgById(manageInst?.package ?? null)}
        hostLimits={hostLimits}
        onClose={onClose}
        onUpdated={handleUpdated}
        onOpenParams={(inst) => setParamsOverrideId(inst.install_id)}
        onOpenUpgrade={(inst) => setUpgradeInstallId(inst.install_id)}
        onOpenUninstall={(inst) => setUninstallInstallId(inst.install_id)}
      />

      <AppUpgradeDrawer
        instance={upgradeInst}
        pkg={pkgById(upgradeInst?.package ?? null)}
        storeSettings={storeSettings}
        onClose={() => setUpgradeInstallId(null)}
        onTaskStarted={(id, title) => {
          void handleUpdated();
          setActiveTask({ id, title });
        }}
      />

      <AppUninstallDialog
        instance={uninstallInst}
        pkg={pkgById(uninstallInst?.package ?? null)}
        storeSettings={storeSettings}
        onClose={() => setUninstallInstallId(null)}
        onTaskStarted={(id, title) => {
          setUninstallInstallId(null);
          onClose();
          onDetachedTask(id, title);
        }}
      />

      <TaskLogDrawer
        taskId={activeTask?.id ?? null}
        title={activeTask?.title}
        onClose={() => {
          setActiveTask(null);
          void handleUpdated();
        }}
        onCompleted={() => {
          void handleUpdated();
        }}
      />
    </>
  );
}
