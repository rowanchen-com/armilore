import { useCallback, useMemo, useState } from 'react';
import type { SqlInstance } from '@/components/databases/use-sql-instances';
import { useI18n } from '@/hooks/use-i18n';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { apiRequest } from '@/lib/api';
import { instanceSource } from '@/lib/databases/instance';
import type { BackupRecord } from './backup-record';
import type { DatabaseDefaults } from './restore';

interface Plan {
  instance: number;
  server_version: string;
  inventory: {
    version: string;
    objects: {
      tables: number;
      views: number;
      sequences: number;
      routines: number;
      triggers: number;
      events: number;
    };
  };
  database: string;
  retrieve: boolean;
  existing: { defaults: DatabaseDefaults } | null;
  archived: DatabaseDefaults;
  sessions: number;
  occupied: boolean;
  conflict: 'version' | 'case_mode' | 'defaults' | null;
  sites: string[];
  schedules: string[];
  revision: string;
}

// A → B → A is a new review. Submit only the exact selection that produced the current plan.
export function useInstanceRestorePlan(
  record: BackupRecord,
  app: SqlInstance | undefined,
  database: string,
  generation: number,
) {
  const { t } = useI18n();
  const base = '/backup-records/' + record.id;
  const max = record.instance_source?.engine === 'postgres' ? 63 : 64;
  const valid =
    database === record.database_name ||
    (database.length <= max && /^[a-z][a-z0-9_]*$/i.test(database));
  const request = useMemo(
    () =>
      app && valid
        ? {
            generation,
            selection: {
              destination: instanceSource(app, app.sql_backup_engine),
              database,
              sha256: record.sha256,
              storage_id: record.local ? null : record.storage_id,
            },
          }
        : null,
    [app, valid, generation, database, record.sha256, record.local, record.storage_id],
  );
  const [review, setReview] = useState<{ request: typeof request; plan: Plan }>();
  const inspect = useCallback(
    async (_read: PollFetcher, signal: AbortSignal) => {
      if (!request) return;
      const plan = await apiRequest<Plan>(base + '/instance-plan', {
        method: 'POST',
        body: JSON.stringify(request.selection),
        signal,
        silent: true,
      });
      signal.throwIfAborted();
      if (
        plan.instance !== request.selection.destination.instance ||
        plan.database !== request.selection.database
      )
        throw new Error(t('bk.planChanged'));
      setReview({ request, plan });
    },
    [base, request, t],
  );
  const { loadError } = usePolling(inspect, { pollMs: 0, delayMs: 300 });

  const current =
    !loadError && request && review?.request === request
      ? { ...review.plan, selection: request.selection }
      : undefined;
  return { valid, loadError, current };
}
