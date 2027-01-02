import type { ComponentProps } from 'react';
import {
  CheckCircle,
  Clock,
  Info,
  MinusCircle,
  Warning,
  WarningCircle,
} from '@phosphor-icons/react';

import { Badge } from '@/components/ui/badge';
import { Spinner } from '@/components/ui/spinner';
import { useI18n } from '@/hooks/use-i18n';
import type { MessageKey } from '@/lib/i18n';

const STATUS_ICONS = {
  info: Info,
  success: CheckCircle,
  destructive: WarningCircle,
  warning: Warning,
  secondary: MinusCircle,
};

interface StatusMeta {
  variant: keyof typeof STATUS_ICONS;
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
    running: { variant: 'info', labelKey: 'status.running', busy: true },
    'app.running': { variant: 'success', labelKey: 'apps.status.running' },
    'app.stopped': { variant: 'secondary', labelKey: 'apps.status.stopped' },
    'app.error': { variant: 'destructive', labelKey: 'apps.status.error' },
    'app.starting': { variant: 'info', labelKey: 'apps.status.starting', busy: true },
    'app.paused': { variant: 'secondary', labelKey: 'apps.status.paused' },
    'app.installed': { variant: 'secondary', labelKey: 'apps.status.installed' },
    'app.absent': { variant: 'warning', labelKey: 'apps.status.absent' },
    'app.busy': { variant: 'info', labelKey: 'apps.status.busy', busy: true },
    'app.unknown': { variant: 'secondary', labelKey: 'apps.status.unknown' },
    pending: { variant: 'secondary', labelKey: 'status.pending' },
    queued: { variant: 'info', labelKey: 'status.queued', busy: true },
    uploading: { variant: 'info', labelKey: 'fs.uploading', busy: true },
    partial: { variant: 'warning', labelKey: 'status.partial' },
    range_sent: { variant: 'info', labelKey: 'fs.rangeSent' },
    started: { variant: 'info', labelKey: 'status.started' },
    success: { variant: 'success', labelKey: 'status.success' },
    failed: { variant: 'destructive', labelKey: 'status.failed' },
    timeout: { variant: 'warning', labelKey: 'status.timeout' },
    interrupted: { variant: 'warning', labelKey: 'tasks.interrupted' },
    cancelling: { variant: 'info', labelKey: 'tkx.stopping', busy: true },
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

interface StatusBadgeProps extends Omit<ComponentProps<'span'>, 'children'> {
  /** Status value from the API, for example `running`, `applied` or `expired`. */
  status: string;
}

/** Translated, colored status label. A value it does not know is shown as it is. */
export function StatusBadge({ status, ...props }: StatusBadgeProps) {
  const { t } = useI18n();
  const key = status.toLowerCase();
  const meta =
    STATUS_META.get(key) ?? (key.startsWith('app.') ? STATUS_META.get('app.unknown') : undefined);

  if (!meta) {
    return (
      <Badge variant="outline" {...props}>
        {status}
      </Badge>
    );
  }
  const Icon = key === 'pending' ? Clock : STATUS_ICONS[meta.variant];
  return (
    <Badge variant={meta.variant} {...props}>
      {meta.busy ? (
        <Spinner aria-hidden className="size-3.5" />
      ) : (
        <Icon
          aria-hidden
          weight={meta.variant === 'secondary' ? 'regular' : 'fill'}
          className="size-3.5"
        />
      )}
      {t(meta.labelKey)}
    </Badge>
  );
}
