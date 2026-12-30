import { useI18n } from '@/hooks/use-i18n';
export interface ContainerLimits {
  RestartPolicy?: { Name?: string; MaximumRetryCount?: number };
  CPUs?: number;
  MemoryMiB?: number;
  MemoryReservationMiB?: number;
  PidsLimit?: number;
  CpuShares?: number;
}
export function ContainerLimitsSummary({ current }: { current: ContainerLimits }) {
  const { t } = useI18n();
  const policy = current.RestartPolicy;
  const retries = policy?.MaximumRetryCount;
  return (
    <dl className="grid grid-cols-2 gap-3 rounded-md bg-muted/50 p-3 sm:grid-cols-3">
      {(
        [
          ['containers.restartPolicy', (policy?.Name ?? '') + (retries ? ':' + retries : '')],
          ['containers.cpus', current.CPUs],
          ['containers.memory', current.MemoryMiB],
          [
            'containers.processLimit',
            current.PidsLimit && current.PidsLimit > 0 ? current.PidsLimit : null,
          ],
          ['containers.cpuShares', current.CpuShares],
          ['containers.reservation', current.MemoryReservationMiB],
        ] as const
      ).map(([label, value]) => (
        <div key={label}>
          <dt className="text-xs text-muted-foreground">{t(label)}</dt>
          <dd className="mt-1 font-medium tabular-nums">{value || '—'}</dd>
        </div>
      ))}
    </dl>
  );
}
