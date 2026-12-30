import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { api, errorMessage } from '@/lib/api';
import type { SqlProfile } from '@/lib/databases/profiles';

export function useSqlProfiles(enabled = true) {
  const [profiles, setProfiles] = useState<SqlProfile[]>([]);
  const addProfile = (item: SqlProfile) =>
    setProfiles((current) => [item, ...current.filter((p) => p.name !== item.name)]);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    void api
      .get<SqlProfile[]>('/database-profiles', true)
      .then((list) => {
        if (live)
          setProfiles((current) => [
            ...current,
            ...list.filter(
              (p) =>
                (p.engine === 'mysql' || p.engine === 'postgres') &&
                !current.some((item) => item.name === p.name),
            ),
          ]);
      })
      .catch((e: unknown) => {
        if (live) toast.error(errorMessage(e));
      });
    return () => {
      live = false;
    };
  }, [enabled]);

  return { profiles, addProfile };
}
