import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';

import { AppParamsDialog } from '@/components/apps/app-params-dialog';
import { AppUninstallDialog } from '@/components/apps/app-uninstall-dialog';
import { AppUpgradeDialog } from '@/components/apps/app-upgrade-dialog';
import { AppWorkbench } from '@/components/apps/workbench';
import { useAppCatalog } from '@/components/apps/use-app-catalog';
import { useI18n } from '@/hooks/use-i18n';

interface QuickAppSettingsHostProps {
  initialView?: 'config' | 'params';
  installId: number;
  onClose: () => void;
  onUpdated: () => void;
  onDetachedTask: (id: number, title: string) => void;
  onLoadingChange?: (loading: boolean) => void;
}

export default function QuickAppSettingsHost({
  initialView,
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

  const [view, setView] = useState<{
    id: number;
    action: 'workbench' | 'params' | 'upgrade' | 'uninstall';
  }>({ id: installId, action: initialView === 'params' ? 'params' : 'workbench' });
  const activeInst = instById(view.id);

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
  const shared = {
    pkg: pkgById(activeInst?.package ?? null),
    onClose,
    onUpdated: handleUpdated,
  };
  return (
    <>
      <AppWorkbench
        initialTab={initialView === 'config' ? 'config' : undefined}
        {...shared}
        instances={installed}
        instance={view.action === 'workbench' ? activeInst : null}
        hostLimits={hostLimits}
        onOpenParams={(inst) => setView({ id: inst.install_id, action: 'params' })}
        onOpenUpgrade={(inst) => setView({ id: inst.install_id, action: 'upgrade' })}
        onOpenUninstall={(inst) => setView({ id: inst.install_id, action: 'uninstall' })}
      />
      <AppParamsDialog
        initialEdit={initialView === 'params'}
        installedInstances={installed}
        {...shared}
        instance={view.action === 'params' ? activeInst : null}
        hostLimits={hostLimits}
        onTaskStarted={onDetachedTask}
      />
      <AppUpgradeDialog
        {...shared}
        instance={view.action === 'upgrade' ? activeInst : null}
        storeSettings={storeSettings}
        onTaskStarted={onDetachedTask}
      />
      <AppUninstallDialog
        {...shared}
        instance={view.action === 'uninstall' ? activeInst : null}
        storeSettings={storeSettings}
        onTaskStarted={onDetachedTask}
      />
    </>
  );
}
