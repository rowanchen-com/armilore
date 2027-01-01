import { useState } from 'react';
import { ArrowsClockwise, Pause, Play, SlidersHorizontal } from '@phosphor-icons/react';
import { DialogPresence } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { InstanceStatus } from '@/components/apps/instance-status';
import { InstanceTask } from '@/components/apps/instance-task';
import { useInstanceAction } from '@/components/apps/use-instance-action';
import { EngineConfigDrawer } from '@/components/apps/workbench/engine-config-drawer';
import { useI18n } from '@/hooks/use-i18n';
import { useAuth } from '@/hooks/use-auth';
import type { InstalledAppInstance } from '@/lib/apps/types';

export function EngineControls({
  instance,
  reload,
}: {
  instance: InstalledAppInstance;
  reload: () => void;
}) {
  const { t } = useI18n();
  const { isAdmin } = useAuth();
  const [config, setConfig] = useState(false);
  const { run, busy, task, runningActionId } = useInstanceAction(instance, reload, () => {});
  const running = instance.service_status === 'running';
  const actions = [running ? 'stop' : 'start', 'restart'] as const;
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border-strong bg-muted/25 px-3 py-2.5 text-sm">
        <strong>{instance.app_name}</strong>
        <InstanceStatus instance={instance} dot />
        <span className="text-muted-foreground tabular-nums">
          {instance.version}
          {instance.port && ' · ' + instance.port}
        </span>
        {isAdmin && (
          <div className="ml-auto flex flex-wrap items-center gap-2">
            {actions.map((id) => {
              const action = instance.actions.find((a) => a.id === id);
              if (!action) return null;
              const Icon = id === 'stop' ? Pause : id === 'start' ? Play : ArrowsClockwise;
              return (
                <Button
                  key={id}
                  size="sm"
                  variant="outline"
                  disabled={busy || !instance.runner_available}
                  onClick={() => void run(action)}
                >
                  {runningActionId === id ? <Spinner /> : <Icon />}
                  {t(id === 'start' ? 'apps.start' : id === 'stop' ? 'apps.stop' : 'apps.restart')}
                </Button>
              );
            })}
            {instance.deep_manage && (
              <Button size="sm" variant="outline" onClick={() => setConfig(true)}>
                <SlidersHorizontal />
                {t('web.engineConfigure')}
              </Button>
            )}
          </div>
        )}
      </div>
      {runningActionId && task && <InstanceTask task={task} />}
      <DialogPresence>
        {config && (
          <EngineConfigDrawer
            engine={instance}
            onClose={() => {
              setConfig(false);
              reload();
            }}
          />
        )}
      </DialogPresence>
    </>
  );
}
