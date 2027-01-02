import { useEffect } from 'react';
import { DialogPresence } from '@/components/ui/dialog';
import { AppDialog } from '@/components/apps/app-dialog';
import { AppParamsDialog } from '@/components/apps/app-params-dialog';
import { AppUninstallDialog } from '@/components/apps/app-uninstall-dialog';
import { AppUpgradeDialog } from '@/components/apps/app-upgrade-dialog';
import { useAppCatalog } from '@/components/apps/use-app-catalog';
import { AppWorkbench } from '@/components/apps/workbench';
import { TaskLogDialog } from '@/components/tasks/task-log-dialog';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/hooks/use-i18n';

export type EngineView =
  | { action: 'workbench' | 'params' | 'upgrade' | 'uninstall'; id: number; pkg: string }
  | { action: 'task'; id: number; title: string };

interface Props {
  view: EngineView;
  onView: (view: EngineView) => void;
  onClose: () => void;
  onUpdated: () => void;
  onLoadingChange: (loading: boolean) => void;
}

// Mount the same catalog and dialogs as Installed only while managing an engine.
export default function EngineWorkbench({
  view,
  onView,
  onClose,
  onUpdated,
  onLoadingChange,
}: Props) {
  const { t } = useI18n();
  const {
    installed,
    instancesLoaded,
    instById,
    pkgById,
    storeSettings,
    hostLimits,
    loadAll,
    loadError,
    refreshing,
  } = useAppCatalog({ trackProgress: false });
  const target = instancesLoaded && view.action !== 'task' ? instById(view.id) : null;
  const instance = view.action !== 'task' && target?.package === view.pkg ? target : null;
  const missing = view.action !== 'task' && !instance;
  useEffect(() => onLoadingChange(missing && refreshing), [missing, refreshing, onLoadingChange]);

  const shared = {
    pkg: instance ? pkgById(instance.package) : null,
    onClose,
    onUpdated: async () => {
      await loadAll();
      onUpdated();
    },
  };
  const onTaskStarted = (id: number, title: string) => onView({ action: 'task', id, title });

  return (
    <>
      <DialogPresence>
        {missing && !refreshing && (
          <AppDialog title={t('web.engineConfigure')} onClose={onClose}>
            <div className="flex items-center gap-3 p-5">
              <span role="alert">{loadError || t('apps.runtimeChanged')}</span>
              <Button variant="outline" onClick={() => void loadAll()}>
                {t('common.refresh')}
              </Button>
            </div>
          </AppDialog>
        )}
      </DialogPresence>
      <AppWorkbench
        {...shared}
        instance={view.action === 'workbench' ? instance : null}
        instances={installed}
        hostLimits={hostLimits}
        initialTab="status"
        onOpenParams={(inst) =>
          onView({ action: 'params', id: inst.install_id, pkg: inst.package })
        }
        onOpenUpgrade={(inst) =>
          onView({ action: 'upgrade', id: inst.install_id, pkg: inst.package })
        }
        onOpenUninstall={(inst) =>
          onView({ action: 'uninstall', id: inst.install_id, pkg: inst.package })
        }
      />
      <AppParamsDialog
        {...shared}
        instance={view.action === 'params' ? instance : null}
        installedInstances={installed}
        hostLimits={hostLimits}
        onTaskStarted={onTaskStarted}
      />
      <AppUpgradeDialog
        {...shared}
        instance={view.action === 'upgrade' ? instance : null}
        storeSettings={storeSettings}
        onTaskStarted={onTaskStarted}
      />
      <AppUninstallDialog
        {...shared}
        instance={view.action === 'uninstall' ? instance : null}
        storeSettings={storeSettings}
        onTaskStarted={onTaskStarted}
      />
      <TaskLogDialog
        taskId={view.action === 'task' ? view.id : null}
        title={view.action === 'task' ? view.title : undefined}
        onClose={onClose}
        onCompleted={onUpdated}
      />
    </>
  );
}
