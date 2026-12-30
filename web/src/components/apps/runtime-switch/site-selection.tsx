import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { runtimeIssue } from '@/components/websites/batch/operations';
import type { FastCgiRuntime } from '@/lib/apps/fastcgi';
import type { Website } from '@/components/websites/types';
import { useI18n } from '@/hooks/use-i18n';

interface SelectionProps {
  sites: Website[];
  runtime?: FastCgiRuntime;
  ids: number[];
  setIds: (value: number[]) => void;
  busy: boolean;
}

export function SiteSelection({ sites, runtime, ids, setIds, busy }: SelectionProps) {
  const { t } = useI18n();
  const [query, setQuery] = useState('');
  const needle = query.trim().toLowerCase();
  const filtered = sites.filter((site) =>
    [site.primary_domain, site.name, site.remark, site.spec?.fastcgi_pool].some((text) =>
      text?.toLowerCase().includes(needle),
    ),
  );

  return (
    <div className="space-y-2">
      <Input
        placeholder={t('web.filter')}
        aria-label={t('web.filter')}
        value={query}
        disabled={busy}
        onChange={(e) => setQuery(e.target.value)}
      />
      <div className="flex flex-wrap items-center justify-between gap-1">
        <Button
          variant="ghost"
          size="sm"
          disabled={busy || !filtered.some((site) => !runtimeIssue(site, runtime))}
          onClick={() =>
            setIds(
              filtered
                .filter((site) => !runtimeIssue(site, runtime))
                .slice(0, 100)
                .map((site) => site.id),
            )
          }
        >
          {t('siteBatch.select')}
        </Button>
        <Button variant="ghost" size="sm" disabled={busy || !ids.length} onClick={() => setIds([])}>
          {t('apps.clearSelection')}
        </Button>
      </div>
      <div className="max-h-[32dvh] divide-y overflow-y-auto rounded-lg border">
        {filtered.map((site) => {
          const reason = runtimeIssue(site, runtime);
          const checked = ids.includes(site.id);
          return (
            <label key={site.id} className="flex items-center gap-3 px-3 py-2 hover:bg-muted">
              <input
                type="checkbox"
                className="size-4 shrink-0 accent-primary"
                disabled={busy || !!reason || (!checked && ids.length >= 100)}
                checked={checked}
                onChange={() =>
                  setIds(checked ? ids.filter((id) => id !== site.id) : [...ids, site.id])
                }
              />
              <span className="min-w-0 flex-1 break-all">
                {site.primary_domain}
                {site.spec?.fastcgi_pool && (
                  <code className="block text-xs text-muted-foreground">
                    {site.spec.fastcgi_pool}
                  </code>
                )}
              </span>
              <span className="max-w-1/2 text-right text-xs text-muted-foreground">
                {t(reason ?? (site.enabled ? 'common.enabled' : 'common.disabled'))}
              </span>
            </label>
          );
        })}
        {!filtered.length && <p className="p-3">{t('common.empty')}</p>}
      </div>
      {sites.length > 100 && <p>{t('siteBatch.limit')}</p>}
    </div>
  );
}
