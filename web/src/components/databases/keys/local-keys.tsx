import { useCallback, useState } from 'react';
import { DialogPresence } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/hooks/use-i18n';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import type { InstalledAppInstance } from '@/lib/apps/types';
import type { DbProfile, SqlProfile } from '@/lib/databases/profiles';
import { ProfileDialog } from '../profile-dialog';
import { KeyBrowser } from './key-browser';
import { ProfileSwitch } from './connections';

export function LocalKeys({
  instance,
  revision,
}: {
  instance: InstalledAppInstance;
  revision: number;
}) {
  const { t } = useI18n();
  const [profiles, setProfiles] = useState<DbProfile[]>();
  const [selected, setSelected] = useState<string>();
  const [working, setWorking] = useState(false);
  const [draft, setDraft] = useState<SqlProfile>();
  const [db, setDb] = useState(0);
  const load = useCallback(
    async (read: PollFetcher) => setProfiles(await read<DbProfile[]>('/database-profiles')),
    [],
  );
  const { loadError, refresh } = usePolling(load, { pollMs: 0, delayMs: 0, refreshKey: revision });
  const port = Number(instance.port);
  const local =
    profiles?.filter(
      (p) =>
        p.engine === 'redis' &&
        p.port === port &&
        ['127.0.0.1', 'localhost', '::1'].includes(p.host),
    ) ?? [];
  const profile = local.find((p) => p.name === selected) ?? local[0];
  function select(p: DbProfile) {
    setSelected(p.name);
    setDb(0);
  }
  if (loadError)
    return (
      <p role="alert" className="text-destructive">
        {loadError}
      </p>
    );
  if (!profiles) return <p role="status">{t('common.loading')}</p>;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {profile && (
          <ProfileSwitch profiles={local} current={profile.name} disabled={working} open={select} />
        )}
        <Button
          disabled={working}
          variant={profile ? 'outline' : 'default'}
          onClick={() =>
            setDraft({
              name: profiles.some((p) => p.name === instance.name)
                ? instance.name + '-' + port
                : instance.name,
              engine: 'redis',
              host: '127.0.0.1',
              port,
              username: '',
            })
          }
        >
          {t('runtime.addConnection')}
        </Button>
      </div>
      {profile && (
        <KeyBrowser
          key={JSON.stringify([profile.name, profile.created_at, revision])}
          profile={profile}
          working={working}
          setWorking={setWorking}
          initialDb={db}
          onDbChange={setDb}
        />
      )}
      <DialogPresence>
        {draft && (
          <ProfileDialog
            initial={draft}
            onClose={() => setDraft(undefined)}
            onSaved={(value, created_at) => {
              const saved = { ...value, created_at };
              setProfiles([saved, ...profiles]);
              select(saved);
              refresh();
            }}
          />
        )}
      </DialogPresence>
    </div>
  );
}
