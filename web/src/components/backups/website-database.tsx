import { useCallback, useState } from 'react';
import { NativeInput } from '@/components/ui/native-input';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/hooks/use-i18n';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { connectionOf, type DbProfile } from '@/lib/databases/profiles';
import type { WebsiteDatabase } from '@/lib/schedules/jobs';
import type { BackupWebsite } from './backup-sources';

export function WebsiteDatabaseOption({
  site,
  value,
  onChange,
}: {
  site: BackupWebsite;
  value?: WebsiteDatabase | null;
  onChange: (database?: WebsiteDatabase) => void;
}) {
  const { t } = useI18n();
  const binding = site.spec?.database;
  const [profiles, setProfiles] = useState<DbProfile[]>();
  const hasDatabase = !!binding;
  const load = useCallback(
    async (read: PollFetcher) => {
      if (hasDatabase) setProfiles(await read<DbProfile[]>('/database-profiles'));
    },
    [hasDatabase],
  );
  const { loadError, refresh } = usePolling(load, { pollMs: 0, delayMs: 0 });
  const shown = value || binding;
  if (!shown) return null;

  const profile = profiles?.find(
    (item) =>
      item.name === binding?.profile && (item.engine === 'mysql' || item.engine === 'postgres'),
  );
  const selected =
    profile && binding
      ? {
          profile: profile.name,
          name: binding.name,
          expected: connectionOf(profile),
          created_at: profile.created_at,
        }
      : undefined;
  const stale =
    !binding ||
    (profiles &&
      (!selected ||
        (value &&
          (selected.profile !== value.profile ||
            selected.name !== value.name ||
            selected.created_at !== value.created_at ||
            selected.expected.engine !== value.expected.engine ||
            selected.expected.host !== value.expected.host ||
            selected.expected.port !== value.expected.port ||
            selected.expected.username !== value.expected.username))));

  return (
    <div className="min-w-0 basis-full space-y-1.5">
      <label className="flex items-start gap-2 text-sm">
        <NativeInput
          type="checkbox"
          className="mt-0.5 size-4 shrink-0 accent-primary"
          checked={!!value}
          disabled={!value && !selected}
          onChange={(event) => onChange(event.target.checked ? selected : undefined)}
        />
        <span className="min-w-0 break-all">
          {t('bk.includeDatabase')} · {shown.profile} / {shown.name}
        </span>
      </label>
      {loadError ? (
        <div role="alert" className="text-xs text-destructive">
          {loadError}{' '}
          <Button type="button" variant="link" size="xs" onClick={refresh}>
            {t('common.refresh')}
          </Button>
        </div>
      ) : stale ? (
        <p className="text-xs text-destructive" role="alert">
          {t('bk.bindingChanged')}
        </p>
      ) : (
        value && <p className="text-xs leading-relaxed text-muted-foreground">{t('bk.pairHint')}</p>
      )}
    </div>
  );
}
