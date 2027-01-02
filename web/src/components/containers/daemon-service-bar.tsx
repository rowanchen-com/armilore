import { ArrowClockwise, Play, Stop } from '@phosphor-icons/react';
import { AsyncButton } from '@/components/common/async-button';
import { Badge } from '@/components/ui/badge';
import { useI18n } from '@/hooks/use-i18n';
import type { DaemonAction, DaemonState } from '@/lib/docker/daemon';
import { DockerIcon } from './docker-icon';

const actions = [
  ['start', Play, 'containers.start', 'daemon.startHint'],
  ['reload', ArrowClockwise, 'logs.act.reload', 'daemon.reloadHint'],
  ['stop', Stop, 'containers.stop', 'daemon.stopHint'],
  ['restart', ArrowClockwise, 'containers.restart', 'containers.restartWarning'],
] as const;

export function DaemonServiceBar({
  state,
  disabled,
  run,
}: {
  state: DaemonState;
  disabled: boolean;
  run: (action: DaemonAction) => Promise<void>;
}) {
  const { t } = useI18n();
  const active = state.service === 'active';
  const stopped = state.service === 'inactive';
  const failed = state.service === 'failed';
  const cgroup = state.cgroup_version?.replace(/^v/, '');
  const details = [
    state.compose_version && 'Compose ' + state.compose_version,
    state.storage_driver && t('dk.overviewDriver') + ' ' + state.storage_driver,
    (cgroup || state.cgroup_driver) &&
      'cgroup ' + [cgroup && 'v' + cgroup, state.cgroup_driver].filter(Boolean).join(' / '),
    state.docker_root_dir,
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-muted/30 px-4 py-3">
      <div className="flex min-w-0 flex-[1_1_24rem] items-center gap-3">
        <DockerIcon className="size-8 shrink-0 text-[#1d72d8] dark:text-sky-400" />
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-semibold">Docker {state.server_version}</h2>
            <Badge
              variant={
                active ? 'success' : failed ? 'destructive' : stopped ? 'secondary' : 'warning'
              }
              title={state.service}
            >
              {active
                ? t('common.running')
                : stopped
                  ? t('common.stopped')
                  : failed
                    ? t('common.failed')
                    : state.service === 'unknown'
                      ? t('sysx.unknown')
                      : state.service}
            </Badge>
          </div>
          {active && details && (
            <p className="text-sm wrap-anywhere text-muted-foreground">{details}</p>
          )}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {actions.map(([action, Icon, key, hint]) => (
          <AsyncButton
            key={action}
            variant="outline"
            size="sm"
            disabled={disabled || (action === 'start' ? active : stopped || failed)}
            confirm={{
              title: `Docker · ${t(key)}`,
              description: t(hint),
              destructive: action !== 'start',
              confirmText: t(key),
            }}
            onClick={() => run(action)}
          >
            <Icon />
            {t(key)}
          </AsyncButton>
        ))}
      </div>
    </div>
  );
}
