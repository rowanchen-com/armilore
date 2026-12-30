import { Badge } from '@/components/ui/badge';
import {
  containerHealth,
  containerProblem,
  resourceStatus,
  type ContainerState,
} from '@/lib/docker/resources';
import type { Translate } from '@/lib/i18n';

export function ContainerStatus({ row, t }: { row: ContainerState; t: Translate }) {
  const label = resourceStatus(row, t);
  if (!row.State) return <span title={row.Status}>{label}</span>;
  const check = containerHealth(row);
  const ok = row.State === 'running' && (!check || check === 'healthy');
  return (
    <Badge
      variant={
        ok
          ? 'success'
          : containerProblem(row)
            ? 'destructive'
            : row.State === 'exited'
              ? 'secondary'
              : 'warning'
      }
      title={row.Status}
    >
      {label}
    </Badge>
  );
}
