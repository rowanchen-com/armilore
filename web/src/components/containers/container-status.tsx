import type { ReactNode } from 'react';
import { Badge } from '@/components/ui/badge';
import {
  containerHealth,
  containerProblem,
  resourceStatus,
  type ContainerState,
} from '@/lib/docker/resources';
import type { Translate } from '@/lib/i18n';

export function ContainerStatus({
  row,
  t,
  children,
}: {
  row: ContainerState;
  t: Translate;
  children?: ReactNode;
}) {
  const label = resourceStatus(row, t);
  if (!row.State && !children) return <span title={row.Status}>{label}</span>;
  const check = containerHealth(row);
  const ok = row.State === 'running' && (!check || check === 'healthy');
  return (
    <Badge
      variant={
        ok
          ? 'success'
          : containerProblem(row)
            ? 'destructive'
            : !row.State || row.State === 'exited' || row.State === 'created'
              ? 'secondary'
              : 'warning'
      }
      className="max-w-full"
      title={row.Status || label}
    >
      <span className="truncate">{label}</span>
      {children}
    </Badge>
  );
}
