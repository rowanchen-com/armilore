import { WebsiteDatabaseOption } from './website-database';
import type { WebsiteDatabase } from '@/lib/schedules/jobs';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/hooks/use-i18n';
import { useBackupWebsites, type BackupWebsite } from './backup-sources';

export function WebsiteTarget({
  id,
  domain,
  database,
  onDatabaseChange,
  onChange,
}: {
  id?: number;
  domain: string;
  database?: WebsiteDatabase | null;
  onDatabaseChange?: (selected?: WebsiteDatabase) => void;
  onChange: (site: BackupWebsite) => void;
}) {
  const { t } = useI18n();
  const { sites, loadError, refresh } = useBackupWebsites();
  const choices = sites?.filter((site) => ['static', 'php'].includes(site.site_type));
  const selected = choices?.find(
    (site) => site.primary_domain === domain && (!id || id === site.id),
  );
  return (
    <div className="grid min-w-0 max-w-full gap-1">
      <NativeSelect
        required
        aria-label={t('bk.scopeWebsite')}
        value={selected?.id || ''}
        wrapperClassName="w-64 max-w-full"
        onChange={(event) => {
          const site = choices?.find((item) => item.id === Number(event.target.value));
          if (site) onChange(site);
        }}
      >
        <NativeSelectOption disabled value="">
          {loadError
            ? t('bk.chooseSite')
            : !choices
              ? t('common.loading')
              : !choices.length
                ? t('common.empty')
                : t('bk.chooseSite')}
        </NativeSelectOption>
        {choices?.map((site) => (
          <NativeSelectOption key={site.id} value={String(site.id)}>
            {site.primary_domain}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      {loadError ? (
        <div role="alert" className="text-xs text-destructive">
          {loadError}{' '}
          <Button variant="link" size="xs" type="button" onClick={refresh}>
            {t('common.refresh')}
          </Button>
        </div>
      ) : selected ? (
        <span
          className="max-w-64 truncate font-mono text-xs text-muted-foreground"
          title={selected.document_root}
        >
          {selected.document_root}
        </span>
      ) : choices && domain ? (
        <span className="text-xs text-destructive">{t('bk.selectAgain')}</span>
      ) : null}
      {onDatabaseChange && selected && (
        <WebsiteDatabaseOption
          key={selected.id}
          site={selected}
          value={database}
          onChange={onDatabaseChange}
        />
      )}
    </div>
  );
}
