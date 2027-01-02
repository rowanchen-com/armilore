import { useState } from 'react';
import { toast } from 'sonner';
import { CopyButton } from '@/components/common/copy-button';
import {
  DialogPresence,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import { AsyncButton } from '@/components/common/async-button';
import { useI18n } from '@/hooks/use-i18n';
import { api } from '@/lib/api';
import { formatTimestamp } from '@/lib/format';
import type { Delivery } from '@/lib/notifications';
import type { MessageKey } from '@/lib/i18n';

const reasons: Record<string, MessageKey> = {
  smtp: 'common.success',
  SMTP: 'common.failed',
  rejected: 'common.failed',
  blocked: 'jobs.httpBlocked',
  dns: 'jobs.httpDns',
  network: 'common.networkError',
  timeout: 'status.timeout',
  tls: 'jobs.httpTls',
  large: 'notice.large',
  restart: 'notice.restart',
  credentials: 'notice.credentials',
  restore: 'notice.restore',
  replaced: 'notice.replaced',
  ended: 'mon.remindersOff',
  muted: 'mon.mutedEvent',
  gone: 'mon.closed',
};

export function NotificationResult({
  delivery,
  refresh,
}: {
  delivery: Delivery;
  refresh: () => void;
}) {
  const { t } = useI18n();
  const [preview, setPreview] = useState(false);
  const { state, detail, attempts, channel, payload } = delivery;
  const label = payload.alert_id ? t('mon.alertNotice') : t('notice.label');
  const ref = payload.alert_id ?? payload.task_id;
  const content = preview ? JSON.stringify(payload, null, 2) : '';
  const reason = /^\d{3}$/.test(detail)
    ? 'HTTP ' + detail
    : Object.hasOwn(reasons, detail)
      ? t(reasons[detail])
      : '';
  return (
    <div className="max-w-52 space-y-1 text-xs leading-snug whitespace-normal">
      <div className={state === 'failed' ? 'font-medium text-destructive' : 'font-medium'}>
        {t(`notice.delivery_${state}`)}
        {payload.event === 'recovered' && ' · ' + t('notice.recovered')}
      </div>
      <div className="flex items-center gap-2 text-muted-foreground">
        <span className="truncate" title={channel}>
          {channel}
        </span>
        <button
          type="button"
          className="cursor-pointer font-mono text-primary hover:underline"
          aria-haspopup="dialog"
          aria-label={label + ' #' + ref + ' · JSON'}
          onClick={() => setPreview(true)}
        >
          JSON
        </button>
      </div>
      <DialogPresence>
        {preview && (
          <Dialog open onOpenChange={setPreview}>
            <DialogContent className="max-w-xl">
              <DialogHeader>
                <DialogTitle className="break-all">
                  {label} · {channel} · #{ref}
                </DialogTitle>
                <DialogDescription className="break-all font-mono text-xs">
                  Idempotency-Key: {payload.event_id}
                </DialogDescription>
              </DialogHeader>
              <pre className="max-h-[50dvh] overflow-auto rounded-md bg-muted p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap break-all">
                {content}
              </pre>
              <DialogFooter>
                <CopyButton text={content} type="button" size="sm" showLabel />
              </DialogFooter>
            </DialogContent>
          </Dialog>
        )}
      </DialogPresence>
      <span className="block text-muted-foreground" title={formatTimestamp(delivery.updated_at)}>
        {[attempts ? t('notice.attempts', { n: attempts }) : '', reason]
          .filter(Boolean)
          .join(' · ')}
      </span>
      {delivery.held_until && (state === 'queued' || state === 'failed') && (
        <div className="text-warning">
          {t('mon.mutedUntil', { time: formatTimestamp(delivery.held_until) })}
        </div>
      )}
      {!delivery.held_until && state === 'queued' && !!detail && delivery.next_at > 0 && (
        <div>{t('notice.next', { time: formatTimestamp(delivery.next_at) })}</div>
      )}
      {delivery.superseded && <p className="text-muted-foreground">{t('mon.superseded')}</p>}
      {!delivery.superseded && !delivery.held_until && state === 'failed' && (
        <AsyncButton
          size="xs"
          variant="outline"
          confirm={{
            title: t('notice.resend') + ' · ' + channel,
            description: t(payload.alert_id ? 'mon.resendHint' : 'notice.resendHint'),
          }}
          onClick={async () => {
            try {
              await api.post('/notifications/deliveries/' + delivery.id + '/retry', {
                event_id: payload.event_id,
                attempts,
              });
              toast.success(t('notice.delivery_queued'));
            } finally {
              refresh();
            }
          }}
        >
          {t('notice.resend')}
        </AsyncButton>
      )}
    </div>
  );
}
