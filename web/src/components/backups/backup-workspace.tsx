import { DialogPresence } from '@/components/ui/dialog';
import { StorageSelect } from '@/components/backups/storage-select';
import { useComposePlan } from './use-compose-plan';
import { useCallback, useState } from 'react';
import { Archive, ClockClockwise } from '@phosphor-icons/react';
import { connectionOf, type Connection, type DbProfile } from '@/lib/databases/profiles';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/common/async-button';
import { Button } from '@/components/ui/button';
import { ComposeTarget, ComposePreview } from './compose-backup';
import { ProjectOption, type ProjectBackupPlan } from './project-backup';
import { useDeploymentReview } from '@/hooks/use-deployment-review';
import { backupMountLabel } from '@/lib/apps/instances';
import { AppBackupHint, AppTarget } from './app-target';
import type { InstalledAppInstance } from '@/lib/apps/types';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { useI18n } from '@/hooks/use-i18n';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { api } from '@/lib/api';
import { ScheduleEditor } from '@/components/schedules/schedule-editor';
import { InstanceDatabaseTarget } from '@/components/schedules/database-set-target';
import { newJob, type InstanceSelection, type WebsiteDatabase } from '@/lib/schedules/jobs';
import { WebsiteDatabaseOption } from './website-database';
import { useTaskJobs } from '@/components/tasks/use-task-jobs';
import type { SubmittedTask } from '@/lib/tasks/status';
import { BackupRecords } from './backup-records';
import type { StorageTarget } from '@/lib/backup-storage';
import { DatabaseTarget } from '@/components/databases/database-target';
import { DirectoryTarget, DirectoryExclusions, DirectoryStatus } from './directory-target';
import { WebsiteTarget } from './website-target';
import { directoryPath, useDirectoryPlan, scopeLabels, type BackupWebsite } from './backup-sources';

type Scope = keyof typeof scopeLabels;
type SiteScope = 'website' | 'database';

export function BackupWorkspace({
  site,
  part,
  fixedDatabase,
  fixedInstance,
  fixedApp,
  initialProject = false,
  initialCompose,
  initialDirectory,
  onShowService,
  onLeave,
  onBusyChange,
}: {
  site?: BackupWebsite;
  part?: SiteScope;
  fixedDatabase?: { profile: DbProfile; name: string };
  fixedInstance?: InstanceSelection;
  fixedApp?: InstalledAppInstance;
  initialProject?: boolean;
  initialCompose?: string;
  initialDirectory?: string;
  onShowService?: () => void;
  onLeave?: () => void;
  onBusyChange?: (busy: boolean) => void;
}) {
  const { t } = useI18n();
  const [targets, setTargets] = useState<StorageTarget[]>([]);
  const [storageId, setStorageId] = useState(0);
  const [scope, setScope] = useState<Scope>(
    fixedInstance
      ? 'instance_database'
      : fixedApp
        ? 'app'
        : fixedDatabase
          ? 'database'
          : (part ??
            (initialCompose ? 'compose' : initialDirectory !== undefined ? 'directory' : 'panel')),
  );
  const [selectedInstance, selectInstance] = useState<InstanceSelection | null>(null);
  const localSql = scope === 'instance_database';
  const instance = localSql ? (fixedInstance ?? selectedInstance) : null;
  const [pickedApp, setApp] = useState<InstalledAppInstance>();
  const app = scope === 'app' ? (fixedApp ?? pickedApp) : undefined;
  const [fullFor, selectFull] = useState<number | undefined>(
    initialProject ? fixedApp?.install_id : undefined,
  );
  const full = !!app && fullFor === app.install_id;
  const preview = useDeploymentReview<ProjectBackupPlan>(
    app?.install_id ?? 0,
    'project-backup',
    full,
  );
  const reviewed = preview.review?.space.sufficient ? preview.review : undefined;
  const [linked, setLinked] = useState<WebsiteDatabase>();
  const [picked, setPicked] = useState<BackupWebsite>();
  const [name, setName] = useState(initialCompose ?? initialDirectory ?? '');
  const compose = scope === 'compose';
  const stack = useComposePlan(compose ? name : '');
  const stackReview = stack.review?.space.sufficient ? stack.review : undefined;
  const destination = targets.find((item) => item.id === storageId);
  const incomplete =
    (full && !reviewed) || (compose && !stackReview) || (storageId !== 0 && !destination);
  const project = compose ? stackReview : full ? reviewed : undefined;
  const [databaseName, setDatabaseName] = useState('');
  const [selection, setSelection] = useState<Connection>();
  const [wholeInstance, setWholeInstance] = useState(false);
  const [excludes, setExcludes] = useState('');
  const [working, setPending] = useState(false);
  function setWorking(value: boolean) {
    setPending(value);
    onBusyChange?.(value);
  }
  const [schedule, setSchedule] = useState(false);
  const jobs = useTaskJobs();
  const loadTargets = useCallback(async (read: PollFetcher) => {
    setTargets(await read<StorageTarget[]>('/backup-targets'));
  }, []);
  const { loadError, refresh } = usePolling(loadTargets, {
    trackProgress: false,
    pollMs: 0,
    delayMs: 0,
  });
  const selectedSite = site ?? picked;
  const linkedDb = fixedDatabase
    ? { profile: fixedDatabase.profile.name, name: fixedDatabase.name }
    : site?.spec?.database;
  const fixed = !!fixedInstance || !!site || !!fixedDatabase || !!fixedApp;
  const expected = fixedDatabase ? connectionOf(fixedDatabase.profile) : selection;
  const target = instance
    ? instance.source.name
    : scope === 'website'
      ? (selectedSite?.primary_domain ?? '')
      : scope === 'database' && fixed
        ? (linkedDb?.profile ?? '')
        : scope === 'app'
          ? (app?.name ?? '')
          : scope === 'directory'
            ? directoryPath(name)
            : name.trim();
  const database =
    scope === 'database' ? (fixed ? (linkedDb?.name ?? '') : databaseName.trim()) : '';
  const directory = scope === 'directory';
  const plan = useDirectoryPlan(directory ? target : '');
  const filter = localSql
    ? new URLSearchParams({
        scope,
        ...(instance ? { install_id: String(instance.source.instance) } : {}),
        ...(instance?.names.length === 1 ? { database_name: instance.names[0] } : {}),
      }).toString()
    : directory || compose
      ? new URLSearchParams(target ? { scope, target_name: target } : { scope }).toString()
      : app
        ? new URLSearchParams({ scope, install_id: String(app.install_id) }).toString()
        : scope === 'website' && selectedSite
          ? new URLSearchParams({ scope, website_id: String(selectedSite.id) }).toString()
          : scope === 'database' && target && (wholeInstance || database)
            ? new URLSearchParams({
                scope,
                target_name: target,
                database_name: database,
              }).toString()
            : '';

  const scheduleSite = scope === 'website' ? selectedSite : undefined;
  const canSchedule =
    !!instance?.names.length ||
    (compose && !!stackReview) ||
    (directory && !!plan.identity) ||
    !!app ||
    !!scheduleSite ||
    (scope === 'database' && !!target && !!expected && (wholeInstance || !!database));
  async function create() {
    if (incomplete) return;
    setWorking(true);
    try {
      if (localSql) {
        if (!instance?.names.length) return;
        jobs.submitted(
          await api.post<SubmittedTask>('/backup-records/batch', {
            mode: 'databases',
            source: instance.source,
            names: instance.names,
            storage_id: storageId,
            storage_revision: destination?.revision ?? 0,
          }),
        );
        return;
      }
      const result = await api.post<SubmittedTask>('/backup-records', {
        scope,
        target_name: target,
        directory_excludes: directory ? excludes : undefined,
        directory_identity: directory ? plan.identity : undefined,
        install_id: app?.install_id,
        project_revision: project?.revision,
        app_version: app?.version,
        app_root: app?.install_dir,
        database_name: database,
        whole_instance: wholeInstance,
        expected,
        storage_id: storageId,
        storage_revision: destination?.revision ?? 0,
        website_id: selectedSite?.id ?? 0,
        website_database: scheduleSite ? linked : undefined,
        website_root: scope === 'website' ? selectedSite?.document_root : undefined,
      });
      jobs.submitted(result);
    } finally {
      setWorking(false);
    }
  }
  return (
    <>
      <fieldset
        disabled={working}
        className="flex min-w-0 flex-wrap items-start gap-2 rounded-lg border bg-muted/25 p-3"
      >
        {fixed ? (
          <div className="min-w-0 flex-1 basis-60 self-center space-y-1">
            <div className="break-all font-mono text-sm font-medium">
              {instance
                ? target + ' / ' + instance.names.join(', ')
                : app
                  ? full
                    ? app.name
                    : app.install_dir
                  : scope === 'website'
                    ? selectedSite?.document_root
                    : target + ' / ' + database}
            </div>
            {!full && !linked && (
              <p className="text-xs leading-relaxed text-muted-foreground">
                {app ? (
                  <AppBackupHint app={app} onLeave={onLeave} />
                ) : (
                  t(
                    instance
                      ? 'jobs.onceInstancePolicy'
                      : scope === 'website'
                        ? 'bk.filesOnly'
                        : 'bk.databaseOnly',
                  )
                )}
              </p>
            )}
          </div>
        ) : (
          <>
            <NativeSelect
              wrapperClassName="w-48 max-w-full"
              aria-label={t('bk.scope')}
              value={scope}
              onChange={(event) => {
                setScope(event.target.value as Scope);
                setExcludes('');
                setName('');
                setPicked(undefined);
                setLinked(undefined);
                setApp(undefined);
                selectFull(undefined);
                setSelection(undefined);
                setWholeInstance(false);
                setDatabaseName('');
                selectInstance(null);
              }}
            >
              {(Object.keys(scopeLabels) as Scope[]).map((kind) => (
                <NativeSelectOption key={kind} value={kind}>
                  {t(scopeLabels[kind])}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            {directory ? (
              <div className="min-w-0 flex-1 basis-72 space-y-2">
                <DirectoryTarget value={name} onChange={setName} />
                <DirectoryStatus plan={plan} />
                <DirectoryExclusions value={excludes} onChange={setExcludes} />
              </div>
            ) : compose ? (
              <ComposeTarget value={name} onChange={setName} />
            ) : scope === 'website' ? (
              <WebsiteTarget
                id={picked?.id}
                domain={target}
                onChange={(choice) => {
                  setLinked(undefined);
                  setPicked(choice);
                }}
              />
            ) : localSql ? (
              <div className="min-w-0 flex-1 basis-72">
                <InstanceDatabaseTarget
                  value={instance}
                  allowAll={false}
                  onChange={selectInstance}
                />
              </div>
            ) : scope === 'database' ? (
              <DatabaseTarget
                profile={name}
                database={databaseName}
                wholeInstance={wholeInstance}
                onChange={(profile, db, connection, whole) => {
                  setSelection(connectionOf(connection));
                  setWholeInstance(whole);
                  setName(profile);
                  setDatabaseName(db);
                }}
              />
            ) : (
              scope === 'app' && (
                <AppTarget
                  id={app?.install_id}
                  name={app?.name}
                  project={full}
                  onChange={(next) => {
                    selectFull(undefined);
                    setApp(next);
                  }}
                />
              )
            )}
          </>
        )}
        <StorageSelect
          className="w-52 max-w-full"
          targets={targets}
          value={storageId}
          onChange={setStorageId}
        />
        <AsyncButton
          disabled={
            working ||
            incomplete ||
            (localSql && !instance?.names.length) ||
            (scope !== 'panel' && !target) ||
            (directory && !plan.identity) ||
            (scope === 'database' && !wholeInstance && !database)
          }
          confirm={
            project
              ? {
                  title: t(compose ? 'bk.scopeCompose' : 'apps.backupProject') + ' · ' + target,
                  description: [
                    ...(compose
                      ? [t('bk.composePause'), t('bk.composeScope')]
                      : [t(reviewed?.running ? 'bk.projectDowntime' : 'bk.remainStopped')]),
                    project.directory,
                    ...project.extras.map((m) => backupMountLabel(t, m)),
                    t('bk.storage') + ' · ' + (destination?.name ?? t('bk.localOnly')),
                  ].join('\n'),
                  confirmText: t('bk.createObject'),
                }
              : undefined
          }
          onClick={create}
        >
          <Archive className="size-4" />
          {t('bk.createObject')}
        </AsyncButton>
        {canSchedule && (
          <Button
            type="button"
            disabled={incomplete}
            variant="outline"
            onClick={() => setSchedule(true)}
          >
            <ClockClockwise className="size-4" />
            {t('bk.schedule')}
          </Button>
        )}
        {scheduleSite && (
          <WebsiteDatabaseOption
            key={scheduleSite.id}
            site={scheduleSite}
            value={linked}
            onChange={setLinked}
          />
        )}
        {compose && <ComposePreview plan={stack} disabled={working} />}
        {app && (
          <ProjectOption
            checked={full}
            disabled={working}
            preview={preview}
            onChange={(value) => selectFull(value ? app.install_id : undefined)}
          />
        )}
      </fieldset>
      <DialogPresence>
        {canSchedule && schedule && (
          <ScheduleEditor
            initial={{
              ...newJob(),
              name: [t('bk.schedule'), target, database].filter(Boolean).join(' · ').slice(0, 100),
              action: 'object_backup',
              backup_scope: localSql ? 'databases' : scope,
              instance_database: instance,
              directory_excludes: directory ? excludes : undefined,
              directory_identity: directory ? plan.identity : undefined,
              website_id: scheduleSite?.id,
              website_database: scheduleSite ? linked : undefined,
              install_id: app?.install_id,
              project_revision: project?.project_revision,
              database_name: database,
              whole_instance: wholeInstance,
              expected,
              target: localSql ? 'instance' : target,
              storage_id: storageId,
            }}
            fixed={
              localSql
                ? undefined
                : {
                    label: compose
                      ? 'bk.scopeCompose'
                      : directory
                        ? 'bk.scopeDirectory'
                        : app
                          ? 'bk.scopeApp'
                          : scheduleSite
                            ? linked
                              ? 'bk.pair'
                              : 'bk.siteFiles'
                            : wholeInstance
                              ? 'bk.instance'
                              : 'sql.archives',
                    description:
                      directory || compose
                        ? target
                        : target +
                          ' · ' +
                          (wholeInstance
                            ? t('bk.instanceHint')
                            : (app?.install_dir ?? scheduleSite?.document_root ?? database)) +
                          (linked ? ' + ' + linked.profile + ' / ' + linked.name : ''),
                  }
            }
            targets={targets}
            close={() => setSchedule(false)}
            onSaved={() => toast.success(t('bk.scheduleSaved'))}
          />
        )}
      </DialogPresence>
      {loadError && (
        <div role="alert" className="text-sm text-destructive">
          {loadError}
          <Button variant="link" size="sm" onClick={refresh}>
            {t('common.refresh')}
          </Button>
        </div>
      )}
      <BackupRecords
        exclusive={!!onBusyChange}
        onLeave={onLeave}
        filter={filter}
        onShowService={onShowService}
        linkedWebsiteId={scope === 'database' ? site?.id : undefined}
        currentDirectory={plan.identity}
        key={filter}
        version={jobs.version}
        onSubmitted={jobs.submitted}
        onShowTask={jobs.show}
        working={working}
        setWorking={setWorking}
      />
      {jobs.dialog}
    </>
  );
}
