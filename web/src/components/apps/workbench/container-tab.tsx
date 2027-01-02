import { PencilSimple } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/hooks/use-i18n';
import { isPortField } from '@/lib/apps/fields';
import { compatibilityMessage } from '@/lib/apps/instances';
import type { AppSavedConfig, InstalledAppInstance } from '@/lib/apps/types';
import { CapabilityPanel } from './capability-panel';

export function WorkbenchContainerTab({
  instance,
  busy,
  onEdit,
}: {
  instance: InstalledAppInstance;
  busy: boolean;
  onEdit: () => void;
}) {
  const { t } = useI18n();
  return (
    <CapabilityPanel<AppSavedConfig>
      title={t('apps.fpm.container')}
      path={'/apps/installed/' + instance.install_id + '/config'}
      busy={busy}
    >
      {({ advanced, params, compose_changed, config_error, config_revision }) => {
        const issue =
          compatibilityMessage(t, instance.unavailable) ||
          (!config_revision && (config_error || t('apps.snap.noRevision')));
        const ports = Object.entries(params).filter(([key, value]) => isPortField(key) && value);
        const environment = advanced.environment
          ?.split(/\r?\n/)
          .flatMap((line) => line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)=/)?.[1] ?? []);
        const settings = [
          [
            t('apps.containerName'),
            advanced.container_name || instance.container_name || instance.name,
          ],
          [t('apps.restartPolicy'), advanced.restart_policy],
          [
            t('apps.cpuQuota'),
            advanced.cpu_quota > 0 ? advanced.cpu_quota + ' ' + t('apps.cpuUnit') : '∞',
          ],
          [
            t('apps.memoryLimit'),
            advanced.memory_limit > 0 ? advanced.memory_limit + advanced.memory_unit + 'B' : '∞',
          ],
          [
            t('apps.specifyIP'),
            (advanced.allow_port && advanced.specify_ip) ||
              params.bind ||
              (advanced.allow_port ? '0.0.0.0' : '127.0.0.1'),
          ],
          [
            t('apps.port'),
            ports.map(([key, val]) => key + ' = ' + val).join('\n') ||
              instance.fpm_port ||
              instance.port,
          ],
          [
            t('containers.configuredPorts'),
            advanced.extra_ports
              ?.map((port) => port.host + ' → ' + port.target + '/' + port.protocol)
              .join('\n'),
          ],
          [t('containers.envCount'), environment?.join(', ')],
          [
            t('containers.bindings'),
            advanced.mounts
              ?.map(
                (mount) =>
                  mount.source + ' → ' + mount.target + (mount.read_only ? ' (ro)' : ' (rw)'),
              )
              .join('\n'),
          ],
          [t('containers.extraHosts'), advanced.extra_hosts],
        ];
        return (
          <>
            {compose_changed && (
              <p role="status" className="text-sm text-warning">
                {t('apps.composeChanged')}
              </p>
            )}
            <dl className="grid gap-x-6 gap-y-4 rounded-lg border p-4 sm:grid-cols-2">
              {settings.map(([label, value]) => (
                <div className="min-w-0" key={label}>
                  <dt className="text-sm text-muted-foreground">{label}</dt>
                  <dd className="mt-1 font-mono text-sm whitespace-pre-wrap wrap-anywhere">
                    {value || '—'}
                  </dd>
                </div>
              ))}
            </dl>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm text-muted-foreground wrap-anywhere">
                {issue || t('apps.reconfigureWarn')}
              </p>
              <Button disabled={busy || !!issue || !instance.runner_available} onClick={onEdit}>
                <PencilSimple />
                {t('apps.editParams')}
              </Button>
            </div>
          </>
        );
      }}
    </CapabilityPanel>
  );
}
