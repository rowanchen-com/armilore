import { useState } from 'react';
import { toast } from 'sonner';
import { NativeInput } from '@/components/ui/native-input';
import { DialogPresence } from '@/components/ui/dialog';
import { AsyncButton } from '@/components/common/async-button';
import {
  ManualBackupDialog,
  type DatabaseSelection,
  type InstanceSelection,
} from '@/components/backups/manual-backup-dialog';
import type { StorageTarget } from '@/lib/backup-storage';
import { ScheduleEditor } from '@/components/schedules/schedule-editor';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/hooks/use-i18n';
import { api } from '@/lib/api';
import type { InstalledAppInstance } from '@/lib/apps/types';
import { profileTarget, type DbProfile } from '@/lib/databases/profiles';
import { newJob, type ScheduleItem } from '@/lib/schedules/jobs';
import { instanceSource } from '@/lib/databases/instance';

type Source =
  | { profile: DbProfile }
  | { instance: InstalledAppInstance; engine: 'mysql' | 'postgres' };
type Props = Source & {
  picked: string[];
  setSelected: (names: string[]) => void;
  visible: string[];
  filter: string;
  paged?: boolean;
  busy: boolean;
  onJob: (job: { task_id: number }) => void;
};

export function DatabaseBackupActions(props: Props) {
  const { picked, setSelected, visible, filter, busy, onJob } = props;
  const { t } = useI18n();
  const [backup, setBackup] = useState<DatabaseSelection | InstanceSelection>();
  const [plan, setPlan] = useState<{ initial: ScheduleItem; targets: StorageTarget[] }>();
  const visibleChoices = new Set(visible);
  const visibleCount = picked.filter((name) => visibleChoices.has(name)).length;
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <label className="mr-auto flex items-center gap-2 text-sm">
          <NativeInput
            type="checkbox"
            className="accent-primary"
            ref={(box) => {
              if (box) box.indeterminate = visibleCount > 0 && visibleCount < visibleChoices.size;
            }}
            disabled={!visibleChoices.size}
            checked={visibleChoices.size > 0 && visibleCount === visibleChoices.size}
            onChange={(e) =>
              setSelected(
                e.target.checked
                  ? [...new Set([...picked, ...visibleChoices])]
                  : picked.filter((name) => !visibleChoices.has(name)),
              )
            }
          />
          {props.paged
            ? t('common.selectPage')
            : filter.trim()
              ? t('jobs.dbSelectVisible', { count: visibleChoices.size })
              : t('jobs.allDbs')}
        </label>
        {picked.length > 0 && (
          <>
            <span className="text-xs text-muted-foreground" aria-live="polite">
              {t('apps.selectionCount', { count: picked.length })}
              {visibleCount < picked.length &&
                ' · ' + t('jobs.hiddenDbs', { count: picked.length - visibleCount })}
            </span>
            <Button size="sm" variant="ghost" onClick={() => setSelected([])}>
              {t('apps.clearSelection')}
            </Button>

            <AsyncButton
              size="sm"
              disabled={busy}
              onClick={async () => {
                const targets = await api.get<StorageTarget[]>('/backup-targets');
                setBackup(
                  'instance' in props
                    ? { instance: props.instance, engine: props.engine, names: picked, targets }
                    : { profile: props.profile, targets, names: picked },
                );
              }}
            >
              {t('jobs.backUpNow')}
            </AsyncButton>
          </>
        )}
        <AsyncButton
          size="sm"
          variant="outline"
          disabled={busy || !picked.length}
          onClick={async () => {
            const targets = await api.get<StorageTarget[]>('/backup-targets');
            const local = 'instance' in props;
            const initial: ScheduleItem = {
              ...newJob(),
              name: (
                t('jobs.dbSet') +
                ' · ' +
                (local ? props.instance.name : props.profile.name)
              ).slice(0, 100),
              action: 'object_backup',
              backup_scope: 'databases',
              target: local ? 'instance' : 'selection',
              instance_database: local
                ? {
                    source: instanceSource(props.instance, props.engine),
                    all: false,
                    names: picked,
                  }
                : null,
              database_targets: local
                ? null
                : [{ ...profileTarget(props.profile), all: false, names: picked }],
            };
            setPlan({ initial, targets });
          }}
        >
          {t('bk.schedule')}
        </AsyncButton>
      </div>
      <DialogPresence>
        {backup && (
          <ManualBackupDialog
            {...backup}
            close={() => setBackup(undefined)}
            onSubmitted={(task_id) => {
              setSelected([]);
              setBackup(undefined);
              onJob({ task_id });
            }}
          />
        )}
      </DialogPresence>
      <DialogPresence>
        {plan && (
          <ScheduleEditor
            targets={plan.targets}
            initial={plan.initial}
            close={() => setPlan(undefined)}
            onSaved={() => {
              setSelected([]);
              toast.success(t('bk.scheduleSaved'));
            }}
          />
        )}
      </DialogPresence>
    </>
  );
}
