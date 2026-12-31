import { FormField } from '@/components/common/form-section';
import { useCallback, useState } from 'react';
import { ArrowsClockwise } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { useI18n } from '@/hooks/use-i18n';
import type { Website } from './types';

export function SiteSubsiteField({
  sites,
  parentId,
  directory,
  onParentChange,
  onDirectoryChange,
}: {
  sites: Website[];
  parentId: number | undefined;
  directory: string;
  onParentChange: (id: number | undefined) => void;
  onDirectoryChange: (value: string) => void;
}) {
  const { t } = useI18n();
  const parents = sites.filter(
    (site) =>
      !site.spec?.subsite_parent_id && (site.site_type === 'static' || site.site_type === 'php'),
  );
  const [entries, setEntries] = useState<{ id: number; names: string[] }>();
  const load = useCallback(
    async (read: PollFetcher) => {
      if (parentId)
        setEntries({
          id: parentId,
          names: await read<string[]>('/websites/' + parentId + '/directories'),
        });
    },
    [parentId],
  );
  const { loading, loadError, refresh } = usePolling(load, { pollMs: 0 });
  const names = entries && entries.id === parentId ? entries.names : [];
  const parent = parents.find((site) => site.id === parentId);
  return (
    <div className="grid items-start gap-4 sm:grid-cols-2">
      <FormField label={t('web.subsiteParent')} required>
        <NativeSelect
          aria-label={t('web.subsiteParent')}
          value={parentId ?? ''}
          onChange={(event) => {
            const value = Number(event.currentTarget.value);
            onDirectoryChange('');
            onParentChange(Number.isInteger(value) && value > 0 ? value : undefined);
          }}
        >
          <NativeSelectOption value="">{t('web.subsiteChooseParent')}</NativeSelectOption>
          {parents.map((site) => (
            <NativeSelectOption key={site.id} value={site.id}>
              {site.primary_domain}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </FormField>
      <FormField label={t('web.subsiteDirectory')} required error={loadError || undefined}>
        <div className="flex gap-2">
          <NativeSelect
            wrapperClassName="min-w-0 flex-1"
            aria-label={t('web.subsiteDirectory')}
            value={directory}
            disabled={!parent || !names.length}
            onChange={(event) => onDirectoryChange(event.currentTarget.value)}
          >
            <NativeSelectOption value="">
              {t(
                loading && parent
                  ? 'common.loading'
                  : !parent || names.length
                    ? 'web.subsiteDirectoryHint'
                    : 'common.noResults',
              )}
            </NativeSelectOption>
            {names.map((name) => (
              <NativeSelectOption key={name} value={name}>
                {name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <Button
            type="button"
            size="icon"
            variant="outline"
            disabled={!parent || loading}
            aria-label={t('common.refresh')}
            onClick={() => {
              onDirectoryChange('');
              refresh();
            }}
          >
            <ArrowsClockwise />
          </Button>
        </div>
        {parent && (
          <p className="font-mono text-xs wrap-anywhere text-muted-foreground">
            {parent.document_root}/{directory}
          </p>
        )}
      </FormField>
    </div>
  );
}
