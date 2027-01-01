import { Plus, ArrowsClockwise } from '@phosphor-icons/react';
import { DialogPresence } from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { SiteDefaultPages } from '../site-default-pages';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import {
  ManualBackupDialog,
  type WebsiteSelection,
} from '@/components/backups/manual-backup-dialog';
import { useTaskJobs } from '@/components/tasks/use-task-jobs';
import { ScheduleEditor } from '@/components/schedules/schedule-editor';
import type { StorageTarget } from '@/lib/backups/storage';
import { AsyncButton } from '@/components/common/async-button';
import { SearchField } from '@/components/common/search-field';
import { api } from '@/lib/api';
import { siteBackupJob, type ScheduleItem } from '@/lib/schedules/jobs';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { useI18n } from '@/hooks/use-i18n';
import { GroupSelect } from '../site-groups';
import type { SiteGroup } from '../types';
import type { useSiteBatches } from './use-site-batches';

interface Props {
  groups: SiteGroup[];
  groupFilter: number;
  setGroupFilter: (id: number) => void;
  manageGroups: () => void;
  create: () => void;
  reload: () => Promise<void>;
  batches: ReturnType<typeof useSiteBatches>;
  onFilterChange: () => void;
  filter: string;
  setFilter: (value: string) => void;
  category: string;
  setCategory: (value: string) => void;
  isAdmin: boolean;
  locked: boolean;
}

export function SiteToolbar({
  groups,
  groupFilter,
  setGroupFilter,
  manageGroups,
  create,
  reload,
  batches,
  onFilterChange,
  filter,
  setFilter,
  category,
  setCategory,
  isAdmin,
  locked,
}: Props) {
  const { t } = useI18n();
  const [plan, setPlan] = useState<{ initial: ScheduleItem; targets: StorageTarget[] }>();
  const [backup, setBackup] = useState<WebsiteSelection>();
  const jobs = useTaskJobs();
  useEffect(() => {
    if (jobs.version > 0 && jobs.active.length === 0) void reload();
  }, [jobs.version, jobs.active.length, reload]);
  const selected = batches.selected.length;
  const directories = batches.selected.filter((s) => ['static', 'php'].includes(s.site_type));
  const group = selected === 0 ? groups.find((g) => g.id === groupFilter) : undefined;
  return (
    <>
      <div className="flex flex-wrap items-center gap-3 border-b px-card py-3">
        {isAdmin && (
          <div className="flex flex-wrap items-center gap-2">
            <Button onClick={create}>
              <Plus weight="bold" />
              {t('web.addSite')}
            </Button>
            <Button variant="outline" onClick={manageGroups}>
              {t('siteGroup.manage')}
            </Button>
            <SiteDefaultPages />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline">
                  {batches.running && <Spinner className="size-3.5" />}
                  {t('siteBatch.title')} {selected > 0 && '(' + selected + ')'}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                <DropdownMenuItem
                  disabled={!!batches.running}
                  onSelect={() => batches.setDraft([])}
                >
                  {t('siteBatch.create')}
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={!selected || locked}
                  onSelect={() => batches.setDraft(batches.selected)}
                >
                  {t('siteBatch.title')} ({selected})
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => batches.openReport(batches.running?.id)}>
                  {t('siteBatch.history')}
                  {batches.running &&
                    ' #' + batches.running.id + ' · ' + (batches.running.progress ?? 0) + '%'}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            {group && selected === 0 && (
              <AsyncButton
                size="sm"
                variant="outline"
                onClick={async () => {
                  const initial = siteBackupJob([], group.id);
                  initial.name = [t('bk.schedule'), group.name].join(' · ').slice(0, 100);
                  const targets = await api.get<StorageTarget[]>('/backup-targets');
                  setPlan({ initial, targets });
                }}
              >
                {t('bk.schedule')}
                <span className="max-w-32 truncate" title={group.name}>
                  {' '}
                  · {group.name}
                </span>
              </AsyncButton>
            )}
          </div>
        )}
        <div className="ml-auto flex max-w-full flex-wrap items-center gap-2">
          <NativeSelect
            wrapperClassName="w-auto max-w-full"
            aria-label={t('siteBatch.filter')}
            value={category}
            onChange={(e) => {
              batches.selectAll(false);
              onFilterChange();
              setCategory(e.target.value);
            }}
          >
            <NativeSelectOption value="all">{t('siteBatch.filter')}</NativeSelectOption>
            <NativeSelectOption value="php">{t('web.typeRuntime')}</NativeSelectOption>
            <NativeSelectOption value="static">{t('web.typeStatic')}</NativeSelectOption>
            <NativeSelectOption value="proxy">{t('web.typeProxy')}</NativeSelectOption>
            <NativeSelectOption value="deployment">{t('web.typeDeployment')}</NativeSelectOption>
            <NativeSelectOption value="subsite">{t('web.typeSubsite')}</NativeSelectOption>
            <NativeSelectOption value="stream">{t('web.typeStream')}</NativeSelectOption>
            <NativeSelectOption value="enabled">{t('common.enabled')}</NativeSelectOption>
            <NativeSelectOption value="disabled">{t('common.disabled')}</NativeSelectOption>
            <NativeSelectOption value="maintenance">{t('maint.title')}</NativeSelectOption>
            <NativeSelectOption value="error">{t('web.applyError')}</NativeSelectOption>
            <NativeSelectOption value="nocert">{t('web.noCert')}</NativeSelectOption>
          </NativeSelect>
          {groups.length > 0 && (
            <GroupSelect
              groups={groups}
              filter
              value={groupFilter}
              onChange={(id) => {
                batches.selectAll(false);
                onFilterChange();
                setGroupFilter(id);
              }}
            />
          )}
          <SearchField
            className="basis-full sm:w-auto sm:max-w-xs sm:basis-56 sm:flex-1"
            label={t('web.filter')}
            value={filter}
            onChange={(value) => {
              batches.selectAll(false);
              onFilterChange();
              setFilter(value);
            }}
          />
          <AsyncButton
            size="icon"
            variant="outline"
            aria-label={t('common.refresh')}
            onClick={async () => {
              batches.refresh();
              await reload();
            }}
          >
            <ArrowsClockwise />
          </AsyncButton>
        </div>
      </div>
      {isAdmin && selected > 0 && (
        <div className="flex flex-wrap items-center gap-2 border-b border-primary/25 bg-primary/5 px-card py-2.5 text-sm">
          <Button size="sm" disabled={locked} onClick={() => batches.setDraft(batches.selected)}>
            {t('siteBatch.title')} ({selected})
          </Button>
          {directories.length > 0 && (
            <>
              <AsyncButton
                size="sm"
                variant="outline"
                disabled={locked}
                onClick={async () => {
                  const targets = await api.get<StorageTarget[]>('/backup-targets');
                  setBackup({
                    sites: directories,
                    targets,
                    skipped: selected - directories.length,
                  });
                }}
              >
                {t('jobs.backUpNow')} ({directories.length})
              </AsyncButton>
              <AsyncButton
                size="sm"
                variant="outline"
                disabled={locked}
                onClick={async () => {
                  const initial = siteBackupJob(
                    directories.map((s) => s.id),
                    undefined,
                  );
                  initial.name = [t('bk.schedule'), directories[0]?.primary_domain]
                    .join(' · ')
                    .slice(0, 100);
                  const targets = await api.get<StorageTarget[]>('/backup-targets');
                  setPlan({ initial, targets });
                }}
              >
                {t('bk.schedule')} ({directories.length})
              </AsyncButton>
            </>
          )}
          {selected === 100 && (
            <span className="text-xs text-muted-foreground">{t('siteBatch.limit')}</span>
          )}
          <Button
            size="sm"
            variant="ghost"
            className="ml-auto"
            onClick={() => batches.selectAll(false)}
          >
            {t('common.cancel')}
          </Button>
        </div>
      )}
      <DialogPresence>
        {backup && (
          <ManualBackupDialog
            {...backup}
            close={() => setBackup(undefined)}
            onSubmitted={(id) => {
              setBackup(undefined);
              batches.selectAll(false);
              jobs.submitted({ task_id: id });
            }}
          />
        )}
      </DialogPresence>
      {jobs.dialog}
      <DialogPresence>
        {plan && (
          <ScheduleEditor
            initial={plan.initial}
            targets={plan.targets}
            close={() => setPlan(undefined)}
            onSaved={() => {
              batches.selectAll(false);
              void reload();
              toast.success(t('bk.scheduleSaved'));
            }}
          />
        )}
      </DialogPresence>
      {isAdmin && batches.loadError && (
        <p role="alert" className="px-3.5 py-2 text-xs text-destructive">
          {batches.loadError}
        </p>
      )}
    </>
  );
}
