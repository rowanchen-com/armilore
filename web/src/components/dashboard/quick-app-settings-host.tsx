import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';

import { AppManageDialog } from '@/components/apps/app-manage-dialog';
import { AppParamsDialog } from '@/components/apps/app-params-dialog';
import { AppUninstallDialog } from '@/components/apps/app-uninstall-dialog';
import { AppUpgradeDialog } from '@/components/apps/app-upgrade-dialog';
import { AppWorkbench } from '@/components/apps/workbench';
import { TaskLogDialog } from '@/components/tasks/task-log-dialog';
import { useAppCatalog } from '@/components/apps/use-app-catalog';
import { useI18n } from '@/hooks/use-i18n';
import { isContainerApp } from '@/lib/apps/instances';

export interface QuickAppSettingsHostProps {
  installId: number;
  onClose: () => void;
  onUpdated: () => void;
  onDetachedTask: (id: number, title: string) => void;
  onLoadingChange?: (loading: boolean) => void;
}

export default function QuickAppSettingsHost({
  installId,
  onClose,
  onUpdated,
  onDetachedTask,
  onLoadingChange,
}: QuickAppSettingsHostProps) {
  const { t } = useI18n();
  const {
    installed,
    hostLimits,
    storeSettings,
    pkgById,
    instById,
    loadAll,
    instancesReady,
    loadError,
  } = useAppCatalog({ trackProgress: false });

  const [paramsOverrideId, setParamsOverrideId] = useState<number | null>(null);
  const [upgradeInstallId, setUpgradeInstallId] = useState<number | null>(null);
  const [uninstallInstallId, setUninstallInstallId] = useState<number | null>(null);
  const [activeTask, setActiveTask] = useState<{ id: number; title: string } | null>(null);

  const activeInst = instById(installId);

  useEffect(() => {
    onLoadingChange?.(!activeInst && !instancesReady && !loadError);
    if (activeInst || (!instancesReady && !loadError)) return;
    toast.error(instancesReady ? t('siteLink.instanceChanged') : loadError);
    onClose();
    if (instancesReady) onUpdated();
  }, [activeInst, instancesReady, loadError, onClose, onUpdated, onLoadingChange, t]);

  const handleUpdated = useCallback(async () => {
    await loadAll();
    onUpdated();
  }, [loadAll, onUpdated]);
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
      <AppWorkbench
        instances={installed}
        instance={workbenchInst}
        pkg={pkgById(workbenchInst?.package ?? null)}
        hostLimits={hostLimits}
        onClose={onClose}
        onUpdated={handleUpdated}
        onOpenUpgrade={(inst) => setUpgradeInstallId(inst.install_id)}
        onOpenUninstall={(inst) => setUninstallInstallId(inst.install_id)}
      />

      <AppParamsDialog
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

      <AppManageDialog
        instance={manageInst}
        pkg={pkgById(manageInst?.package ?? null)}
        hostLimits={hostLimits}
        onClose={onClose}
        onUpdated={handleUpdated}
        onOpenParams={(inst) => setParamsOverrideId(inst.install_id)}
        onOpenUpgrade={(inst) => setUpgradeInstallId(inst.install_id)}
        onOpenUninstall={(inst) => setUninstallInstallId(inst.install_id)}
      />

      <AppUpgradeDialog
        hostLimits={hostLimits}
        onUpdated={handleUpdated}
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

      <TaskLogDialog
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
