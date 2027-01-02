import { ArrowClockwise, Play, Stop } from '@phosphor-icons/react';
import { AsyncButton } from '@/components/common/async-button';
import { Badge } from '@/components/ui/badge';
import { useI18n } from '@/hooks/use-i18n';
import type { DaemonAction, DaemonState } from '@/lib/docker/daemon';
import { DockerIcon } from './docker-icon';

const actions = [
  ['start', Play, 'containers.start', 'daemon.startHint'],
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
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-muted/30 px-4 py-3">
      <div className="flex min-w-0 flex-wrap items-center gap-2.5">
        <DockerIcon className="size-8 shrink-0 text-[#1d72d8] dark:text-sky-400" />
        <h2 className="font-semibold">Docker</h2>
        <Badge
          variant={active ? 'success' : failed ? 'destructive' : stopped ? 'secondary' : 'warning'}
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
        {state.server_version && (
          <span className="text-sm text-muted-foreground">{state.server_version}</span>
        )}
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
