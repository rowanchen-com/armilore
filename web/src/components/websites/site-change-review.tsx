import { useLayoutEffect, useRef } from 'react';
import { TextDiff } from '@/components/common/text-diff';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { useI18n } from '@/hooks/use-i18n';
import type { SiteReview } from './types';

export function SiteChangeReview({ review }: { review: SiteReview }) {
  const { t } = useI18n();
  const health = new Map(review.health?.map((item) => [item.host, item]));
  const hosts = new Set([...review.plan.domains, ...health.keys()]);
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    heading.current?.focus();
  }, []);
  return (
    <section className="min-h-0 min-w-0 space-y-3 overflow-y-auto motion-safe:animate-in motion-safe:fade-in">
      <div className="flex flex-wrap items-center gap-2">
        <h3 ref={heading} tabIndex={-1} className="font-medium outline-none">
          {t('siteReview.title')}
        </h3>
        <Badge variant={review.plan.enabled ? 'success' : 'secondary'}>
          {t(review.plan.enabled ? 'common.enabled' : 'common.disabled')}
        </Badge>
        {review.plan.cache_active && <Badge variant="secondary">{t('pageCache.tab')}</Badge>}
        {review.health && (
          <Badge variant="success" dot>
            {t('project.health')} · {review.health.length}
          </Badge>
        )}
      </div>
      {review.health ? (
        <div className="max-h-40 overflow-y-auto rounded-md border text-xs">
          {Array.from(hosts, (host) => {
            const check = health.get(host);
            return (
              <div
                key={host}
                className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2 last:border-0"
              >
                <span className="font-mono break-all">{host}</span>
                {check ? (
                  <span className="flex items-center gap-2 tabular-nums">
                    <Badge variant="success">HTTP {check.status}</Badge>
                    {check.duration_ms} ms
                  </span>
                ) : (
                  <span className="text-muted-foreground">{t('redir.title')}</span>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <p className="font-mono text-xs break-all">{review.plan.domains.join(' · ')}</p>
      )}
      <p className="font-mono text-xs break-all text-muted-foreground">{review.plan.path}</p>
      {review.manual && (
        <Alert variant="warning">
          <AlertDescription>{t('siteReview.manual')}</AlertDescription>
        </Alert>
      )}
      {review.auth_changed && (
        <Alert variant="info">
          <AlertDescription>{t('siteReview.auth')}</AlertDescription>
        </Alert>
      )}
      <p className="text-xs leading-relaxed text-muted-foreground">{t('siteReview.hint')}</p>
      <TextDiff original={review.current} modified={review.plan.content} />
    </section>
  );
}
