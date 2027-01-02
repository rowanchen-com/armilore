import type { ReactNode } from 'react';
import { RefreshButton } from '@/components/common/refresh-button';
import { useI18n } from '@/hooks/use-i18n';
import { useRequestReview } from '@/hooks/use-request-review';

export function CapabilityPanel<T>({
  title,
  path,
  busy,
  dirty = false,
  children,
}: {
  title: string;
  path: string;
  busy: boolean;
  dirty?: boolean;
  children: (data: T, refresh: () => void) => ReactNode;
}) {
  const { t } = useI18n();
  // Wait for the instance task to settle before reading the live container again.
  const { review, error, loading, refresh } = useRequestReview<T>(path, !busy, { timeout: 30000 });
  return (
    <section className="space-y-3">
      <header className="flex items-center justify-between gap-3">
        <h3 className="font-medium">{title}</h3>
        <RefreshButton
          compact
          loading={loading}
          disabled={busy || (dirty && !error)}
          onClick={refresh}
        />
      </header>
      {error ? (
        <p role="alert" className="text-sm text-destructive wrap-anywhere">
          {error}
        </p>
      ) : review !== undefined ? (
        children(review, refresh)
      ) : (
        <p role="status" className="text-sm text-muted-foreground">
          {t(busy ? 'apps.status.busy' : 'common.loading')}
        </p>
      )}
    </section>
  );
}
