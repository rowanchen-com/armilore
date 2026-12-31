import { AppDialog } from '@/components/apps/app-dialog';
import { AppUninstallDialog } from '@/components/apps/app-uninstall-dialog';
import { AppUpgradeDialog } from '@/components/apps/app-upgrade-dialog';
import { useAppCatalog } from '@/components/apps/use-app-catalog';
import { AppWorkbench } from '@/components/apps/workbench';
import { TaskLogDialog } from '@/components/tasks/task-log-dialog';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { useI18n } from '@/hooks/use-i18n';

export type EngineView =
  | { action: 'workbench' | 'upgrade' | 'uninstall'; id: number; pkg: string }
  | { action: 'task'; id: number; title: string };

interface Props {
  view: EngineView;
  onView: (view: EngineView) => void;
  onClose: () => void;
  onUpdated: () => void;
}

// Mount the same catalog and dialogs as Installed only while managing an engine.
export default function EngineWorkbench({ view, onView, onClose, onUpdated }: Props) {
  const { t } = useI18n();
  const {
    installed,
    instancesReady,
    instById,
    pkgById,
    storeSettings,
    hostLimits,
    loadAll,
    loadError,
    refreshing,
  } = useAppCatalog({ trackProgress: false });
  if (view.action === 'task') {
    return (
      <TaskLogDialog
        taskId={view.id}
        title={view.title}
        onClose={onClose}
        onCompleted={onUpdated}
      />
    );
  }
  const instance = instById(view.id);
  if (!instancesReady || !instance || instance.package !== view.pkg) {
    return (
      <AppDialog title={t('web.engineConfigure')} onClose={onClose}>
        <div className="flex items-center gap-3 p-5">
          {refreshing ? (
            <Spinner />
          ) : (
            <>
              <span role="alert">{loadError || t('apps.runtimeChanged')}</span>
              <Button variant="outline" onClick={() => void loadAll()}>
                {t('common.refresh')}
              </Button>
            </>
          )}
        </div>
      </AppDialog>
    );
  }
  const shared = {
    instance,
    pkg: pkgById(instance.package),
    onClose,
    onUpdated: async () => {
      await loadAll();
      onUpdated();
    },
  };
  const onTaskStarted = (id: number, title: string) => onView({ action: 'task', id, title });
  if (view.action === 'upgrade') {
    return (
      <AppUpgradeDialog
        {...shared}
        hostLimits={hostLimits}
        storeSettings={storeSettings}
        onTaskStarted={onTaskStarted}
      />
    );
  }
  if (view.action === 'uninstall') {
    return (
      <AppUninstallDialog {...shared} storeSettings={storeSettings} onTaskStarted={onTaskStarted} />
    );
  }
  return (
    <AppWorkbench
      {...shared}
      instances={installed}
      hostLimits={hostLimits}
      initialTab={instance.deep_manage ? 'config' : 'status'}
      onOpenUpgrade={(inst) =>
        onView({ action: 'upgrade', id: inst.install_id, pkg: inst.package })
      }
      onOpenUninstall={(inst) =>
        onView({ action: 'uninstall', id: inst.install_id, pkg: inst.package })
      }
    />
  );
}
