import { useCallback, useState } from 'react';
import { NativeInput } from '@/components/ui/native-input';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import type { SiteGroup, Website } from '@/components/websites/types';
import { useI18n } from '@/hooks/use-i18n';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import type { ScheduleItem } from '@/lib/schedules/jobs';

type Inventory = { sites: Website[]; groups: SiteGroup[] };

export function SiteSetTarget({
  draft,
  edit,
}: {
  draft: ScheduleItem;
  edit: (next: ScheduleItem) => void;
}) {
  const { t } = useI18n();
  const [data, setData] = useState<Inventory>();
  const [search, setSearch] = useState('');
  const load = useCallback(async (read: PollFetcher) => {
    const [sites, groups] = await Promise.all([
      read<Website[]>('/websites'),
      read<SiteGroup[]>('/websites/groups'),
    ]);
    setData({
      sites: sites
        .filter((s) => ['static', 'php'].includes(s.site_type))
        .sort((a, b) => a.primary_domain.localeCompare(b.primary_domain)),
      groups,
    });
  }, []);
  const { loadError, refresh } = usePolling(load, { pollMs: 0, delayMs: 0 });
  const all = draft.target === 'all';
  const sites = new Set(draft.selection?.website_ids);
  const groups = new Set(draft.selection?.website_group_ids);
  const missing = new Set(sites);
  const sizes = new Map<number, number>();
  let count = 0;
  let linked = 0;
  for (const site of data?.sites ?? []) {
    missing.delete(site.id);
    if (site.group_id) sizes.set(site.group_id, (sizes.get(site.group_id) ?? 0) + 1);
    if (all || sites.has(site.id) || groups.has(site.group_id ?? 0)) {
      count++;
      if (site.spec?.database) linked++;
    }
  }
  function toggle(set: Set<number>, id: number) {
    if (set.has(id)) set.delete(id);
    else set.add(id);
    edit({ ...draft, selection: { website_ids: [...sites], website_group_ids: [...groups] } });
  }
  const term = search.trim().toLowerCase();
  const matchingSites =
    data?.sites.filter((s) =>
      [s.primary_domain, s.spec?.database?.name, s.spec?.database?.profile].some((value) =>
        value?.toLowerCase().includes(term),
      ),
    ) ?? [];
  const matchingGroups = data?.groups.filter((g) => g.name.toLowerCase().includes(term)) ?? [];
  return (
    <div className="space-y-2 rounded-md border bg-muted/20 p-3">
      <NativeSelect
        aria-label={t('jobs.siteSet')}
        value={all ? 'all' : 'selection'}
        onChange={(e) => edit({ ...draft, target: e.target.value })}
      >
        <NativeSelectOption value="selection">{t('jobs.chooseSites')}</NativeSelectOption>
        <NativeSelectOption value="all">{t('jobs.allSites')}</NativeSelectOption>
      </NativeSelect>
      {loadError ? (
        <p role="alert" className="text-sm text-destructive">
          {loadError}{' '}
          <Button size="xs" type="button" variant="link" onClick={refresh}>
            {t('common.refresh')}
          </Button>
        </p>
      ) : !data ? (
        <p className="text-sm">{t('common.loading')}</p>
      ) : (
        <>
          {!all && (
            <>
              {missing.size > 0 && (
                <div role="alert" className="text-xs text-destructive">
                  {t('jobs.missingSites', { count: missing.size })}
                  {[...missing].map((id) => (
                    <Button
                      key={id}
                      type="button"
                      variant="outline"
                      size="xs"
                      onClick={() => toggle(sites, id)}
                    >
                      #{id} · {t('siteBatch.exclude')}
                    </Button>
                  ))}
                </div>
              )}
              <Input
                type="search"
                aria-label={t('jobs.findSite')}
                placeholder={t('jobs.findSite')}
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
              <div className="max-h-48 divide-y overflow-auto rounded-md border bg-background text-sm">
                {matchingGroups.length > 0 && (
                  <fieldset className="grid gap-1 p-2">
                    <legend className="pt-2 text-xs text-muted-foreground">
                      {t('siteGroup.title')}
                    </legend>
                    {matchingGroups.map((group) => (
                      <label
                        key={group.id}
                        className="flex cursor-pointer items-center gap-2 rounded px-1 py-1 hover:bg-muted"
                      >
                        <NativeInput
                          type="checkbox"
                          className="accent-primary"
                          checked={groups.has(group.id)}
                          onChange={() => toggle(groups, group.id)}
                        />
                        <span className="flex-1 wrap-anywhere">{group.name}</span>
                        <span className="text-xs tabular-nums text-muted-foreground">
                          {sizes.get(group.id) ?? 0}
                        </span>
                      </label>
                    ))}
                  </fieldset>
                )}
                {matchingSites.length > 0 && (
                  <fieldset className="grid gap-1 p-2">
                    <legend className="pt-2 text-xs text-muted-foreground">
                      {t('bk.scopeWebsite')}
                    </legend>
                    {matchingSites.map((site) => {
                      const inherited = groups.has(site.group_id ?? 0);
                      return (
                        <label
                          key={site.id}
                          className="flex cursor-pointer items-center gap-2 rounded px-1 py-1 hover:bg-muted"
                        >
                          <NativeInput
                            type="checkbox"
                            className="accent-primary"
                            checked={sites.has(site.id)}
                            onChange={() => toggle(sites, site.id)}
                          />
                          <span className="flex-1 min-w-0 wrap-anywhere">
                            {site.primary_domain}
                            {site.spec?.database && (draft.include_site_databases || term) && (
                              <span className="block text-xs text-muted-foreground">
                                {site.spec.database.profile} / {site.spec.database.name}
                              </span>
                            )}
                          </span>
                          {inherited && (
                            <span className="text-xs text-muted-foreground">
                              {t('jobs.viaGroup')}
                            </span>
                          )}
                        </label>
                      );
                    })}
                  </fieldset>
                )}
                {!matchingSites.length && !matchingGroups.length && (
                  <p className="p-3 text-center text-muted-foreground">{t('common.empty')}</p>
                )}
              </div>
            </>
          )}
          <label className="flex items-center gap-2 text-sm font-medium">
            <NativeInput
              type="checkbox"
              className="size-4 shrink-0 accent-primary"
              checked={!!draft.include_site_databases}
              onChange={(e) => edit({ ...draft, include_site_databases: e.target.checked })}
            />
            {t('bk.includeDatabase')}
          </label>
          {draft.include_site_databases && (
            <div className="space-y-1 text-xs leading-relaxed">
              <p className="font-medium tabular-nums" aria-live="polite">
                {t('jobs.siteDbPreview', { linked, files: count - linked })}
              </p>
              <p className="text-muted-foreground">{t('jobs.siteDbPolicy')}</p>
            </div>
          )}
          <p aria-live="polite" className="text-xs leading-relaxed text-muted-foreground">
            {t('jobs.sitePreview', { count })}
          </p>
        </>
      )}
    </div>
  );
}
