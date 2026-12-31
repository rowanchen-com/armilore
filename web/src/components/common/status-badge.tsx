import type { ComponentProps } from 'react';

import { Badge } from '@/components/ui/badge';
import { Spinner } from '@/components/ui/spinner';
import { useI18n } from '@/hooks/use-i18n';
import type { MessageKey } from '@/lib/i18n';
import { cn } from '@/lib/utils';

interface StatusMeta {
  variant: NonNullable<ComponentProps<typeof Badge>['variant']>;
  labelKey: MessageKey;
  /** Work still in progress: the badge shows a spinner. */
  busy?: boolean;
}

/**
 * Every status value the panel shows, keyed by its lowercase API value. A Map rather than an object
 * literal, so a value such as `constructor` cannot hit an `Object.prototype` member.
 */
const STATUS_META = new Map<string, StatusMeta>(
  Object.entries({
    // Tasks (`/tasks`, schedule runs) and operation log results
    running: { variant: 'default', labelKey: 'status.running', busy: true },
    pending: { variant: 'secondary', labelKey: 'status.pending', busy: true },
    queued: { variant: 'secondary', labelKey: 'status.queued', busy: true },
    uploading: { variant: 'secondary', labelKey: 'fs.uploading', busy: true },
    partial: { variant: 'warning', labelKey: 'status.partial' },
    range_sent: { variant: 'secondary', labelKey: 'fs.rangeSent' },
    started: { variant: 'default', labelKey: 'status.started' },
    success: { variant: 'success', labelKey: 'status.success' },
    failed: { variant: 'destructive', labelKey: 'status.failed' },
    timeout: { variant: 'warning', labelKey: 'status.timeout' },
    interrupted: { variant: 'warning', labelKey: 'tasks.interrupted' },
    cancelling: { variant: 'secondary', labelKey: 'tkx.stopping', busy: true },
    cancelled: { variant: 'secondary', labelKey: 'status.cancelled' },
    canceled: { variant: 'secondary', labelKey: 'status.cancelled' },
    // Website config apply
    draft: { variant: 'secondary', labelKey: 'status.draft' },
    applied: { variant: 'success', labelKey: 'status.applied' },
    error: { variant: 'destructive', labelKey: 'status.error' },
    // Certificate validity
    valid: { variant: 'success', labelKey: 'status.valid' },
    expiring: { variant: 'warning', labelKey: 'status.expiring' },
    expired: { variant: 'destructive', labelKey: 'status.expired' },
    // Switches
    enabled: { variant: 'success', labelKey: 'status.enabled' },
    disabled: { variant: 'secondary', labelKey: 'status.disabled' },
  } satisfies Record<string, StatusMeta>),
);

interface StatusBadgeProps extends Omit<ComponentProps<typeof Badge>, 'variant' | 'children'> {
  /** Status value from the API, for example `running`, `applied` or `expired`. */
  status: string;
}

/** Translated, colored status label. A value it does not know is shown as it is. */
export function StatusBadge({ status, ...props }: StatusBadgeProps) {
  const { t } = useI18n();
  const meta = STATUS_META.get(status.toLowerCase());

  if (!meta) {
    return (
      <Badge variant="outline" {...props}>
        {status}
      </Badge>
    );
  }
  return (
    <Badge
      variant={meta.variant}
      dot={!meta.busy}
      {...props}
      className={cn(
        meta.busy && 'rounded-full border-border bg-card px-2.5 text-foreground',
        props.className,
      )}
    >
      {meta.busy && <Spinner aria-hidden />}
      {t(meta.labelKey)}
    </Badge>
  );
}
