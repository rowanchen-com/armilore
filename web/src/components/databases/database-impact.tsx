import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/hooks/use-i18n';
import { formatBytes } from '@/lib/format';

export type Impact = { sessions: number; sites: string[]; schedules: string[] };

export function DatabaseImpact({
  review,
  bytes,
  onSessions,
  busy,
  children,
}: {
  review: Impact;
  bytes: number;
  onSessions?: () => void;
  busy: boolean;
  children?: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-2 rounded-md border bg-muted/30 p-3">
      {children}
      <dt className="text-muted-foreground">{t('dbRemoval.usage')}</dt>
      <dd className="font-medium tabular-nums">{formatBytes(bytes)}</dd>
      <dt className="text-muted-foreground">{t('dbRemoval.sessions')}</dt>
      <dd className="flex flex-wrap items-center gap-2 tabular-nums">
        {review.sessions}
        {review.sessions > 0 && onSessions && (
          <Button size="xs" variant="outline" disabled={busy} onClick={onSessions}>
            {t('diag.sessions')}
          </Button>
        )}
      </dd>
      <dt className="text-muted-foreground">{t('dash.websites')}</dt>
      <dd className="break-all max-h-24 overflow-y-auto">{review.sites.join(', ') || '—'}</dd>
      <dt className="text-muted-foreground">{t('dash.schedules')}</dt>
      <dd className="break-all max-h-24 overflow-y-auto">{review.schedules.join(', ') || '—'}</dd>
    </dl>
  );
}
