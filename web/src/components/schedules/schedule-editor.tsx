import { StorageSelect } from '@/components/backups/storage-select';
import { useComposePlan } from '@/components/backups/use-compose-plan';
import { ComposePreview, ComposeTarget } from '@/components/backups/compose-backup';
import { useId, useState } from 'react';
import { toast } from 'sonner';
import { FormSection } from '@/components/common/form-section';
import { CredentialUsername } from '@/components/common/password-input';
import { NativeInput } from '@/components/ui/native-input';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { useConfirm } from '@/hooks/use-confirm';
import { useI18n } from '@/hooks/use-i18n';
import { ProjectOption, type ProjectBackupPlan } from '@/components/backups/project-backup';
import { useDeploymentReview } from '@/hooks/use-deployment-review';
import { AppTarget } from '@/components/backups/app-target';
import type { MessageKey } from '@/lib/i18n';
import { errorMessage } from '@/lib/api';
import {
  emptyCall,
  saveSchedule,
  type JobAction,
  JOB_ACTIONS,
  type ScheduleItem,
} from '@/lib/schedules/jobs';
import { connectionOf } from '@/lib/databases/profiles';
import { DatabaseTarget } from '@/components/databases/database-target';
import { DatabaseSetTarget, InstanceDatabaseTarget } from './database-set-target';
import { SiteSetTarget } from './site-set-target';
import {
  DirectoryTarget,
  DirectoryExclusions,
  DirectoryStatus,
} from '@/components/backups/directory-target';
import { useDirectoryPlan } from '@/components/backups/backup-sources';
import { WebsiteTarget } from '@/components/backups/website-target';
import { HttpRequests } from './http-requests';
import { useSchedulePreview } from '@/hooks/use-schedule-preview';
import { ScheduleNotice } from './schedule-notice';
import { ScheduleTime } from './schedule-time';
import { ScriptPicker } from './script-library';
import type { StorageTarget } from '@/lib/backup-storage';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';

export function ScheduleEditor({
  initial,
  targets,
  close,
  onSaved,
  fixed,
}: {
  initial: ScheduleItem;
  targets: StorageTarget[];
  close: () => void;
  onSaved: () => void;
  fixed?: { label: MessageKey; description: string };
}) {
  const { t } = useI18n();
  const fieldId = useId();
  const [draft, edit] = useState(initial);
  const [saving, setSaving] = useState(false);
  const timing = useSchedulePreview(draft.expression, draft.timezone);
  const multiple = draft.action === 'object_backup' && draft.backup_scope === 'websites';
  const databases = draft.action === 'object_backup' && draft.backup_scope === 'databases';
  const instance = databases && draft.target === 'instance';
  const directory = draft.action === 'object_backup' && draft.backup_scope === 'directory';
  const [fullFor, selectFull] = useState(initial.project_revision ? initial.install_id : undefined);
  const [confirmedRevision, confirmRevision] = useState('');
  const container =
    draft.action === 'object_backup' &&
    draft.backup_scope === 'app' &&
    !!draft.install_id &&
    !draft.app_missing;
  const full =
    draft.action === 'object_backup' &&
    draft.backup_scope === 'app' &&
    !!draft.install_id &&
    draft.install_id === fullFor;
  const preview = useDeploymentReview<ProjectBackupPlan>(
    draft.install_id ?? 0,
    'project-backup',
    full && !!container,
  );
  const compose = draft.action === 'object_backup' && draft.backup_scope === 'compose';
  const stack = useComposePlan(compose ? (draft.target ?? '') : '');
  const project = full || compose;
  const review = compose ? stack.review : preview.review;
  const loaded = review?.project_revision;
  const sameTarget = compose
    ? initial.target === draft.target
    : full && initial.install_id === draft.install_id;
  const previous =
    initial.backup_scope === draft.backup_scope && sameTarget
      ? initial.project_revision
      : undefined;
  const changedProject = project && !!previous && !!loaded && previous !== loaded;
  const paused =
    project &&
    !draft.enabled &&
    !!initial.id &&
    !!previous &&
    (!loaded || confirmedRevision !== loaded);
  const projectNotReady =
    project &&
    !paused &&
    (!loaded || !review?.space.sufficient || (changedProject && confirmedRevision !== loaded));
  const plan = useDirectoryPlan(directory ? (draft.target ?? '') : '');
  const [accepted, setAccepted] = useState('');
  const original =
    initial.backup_scope === 'directory' &&
    plan.path === initial.target &&
    !!initial.directory_identity;
  const changed = original && !!plan.identity && plan.identity !== initial.directory_identity;
  const keepDisabled = original && !draft.enabled && !!initial.id && accepted !== plan.identity;
  const noSelection =
    draft.action === 'shell'
      ? !draft.script?.trim()
      : draft.action === 'log_cleanup'
        ? !Number.isInteger(draft.retain) || draft.retain < 1 || draft.retain > 365
        : draft.action === 'http'
          ? !draft.http_requests?.length
          : directory
            ? !keepDisabled && (!plan.identity || (changed && accepted !== plan.identity))
            : compose
              ? !draft.target || projectNotReady
              : draft.action === 'object_backup' && draft.backup_scope === 'app'
                ? !draft.target ||
                  projectNotReady ||
                  (draft.enabled && (!draft.install_id || !!draft.app_missing))
                : draft.action === 'object_backup' && draft.backup_scope === 'database'
                  ? !draft.target ||
                    (!draft.whole_instance && !draft.database_name?.trim()) ||
                    (draft.enabled && !draft.expected)
                  : instance
                    ? !draft.instance_database ||
                      (draft.enabled && draft.instance_changed) ||
                      (!draft.instance_database.all && !draft.instance_database.names.length)
                    : databases
                      ? !draft.database_targets?.length ||
                        draft.database_targets.some((entry) => !entry.all && !entry.names.length)
                      : multiple &&
                        draft.target !== 'all' &&
                        !draft.selection?.website_ids.length &&
                        !draft.selection?.website_group_ids.length;
  const cloud = draft.action === 'object_backup' && (draft.storage_id ?? 0) > 0;
  const missingStorage = cloud && !targets.some((item) => item.id === draft.storage_id);
  const local = draft.local_retain ?? -1;
  const separate = cloud && local !== -1;
  const maxLocal = draft.retain || 365;
  const invalidRetention = separate && (!Number.isInteger(local) || local < 0 || local > maxLocal);
  async function save() {
    if (saving || !timing.valid || noSelection || invalidRetention || missingStorage) return;
    setSaving(true);
    try {
      await saveSchedule(
        directory
          ? {
              ...draft,
              target: plan.path,
              directory_identity: keepDisabled ? initial.directory_identity : plan.identity,
            }
          : { ...draft, project_revision: project ? (paused ? previous : loaded) : undefined },
        targets,
      );
      onSaved();
      close();
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setSaving(false);
    }
  }
  const nameId = `${fieldId}-name`;
  const retainId = `${fieldId}-retain`;
  const enabledId = `${fieldId}-enabled`;
  const confirm = useConfirm();
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);

  async function requestClose() {
    if (saving) return;
    if (dirty) {
      const ok = await confirm({
        title: t('fs.discard'),
        confirmText: t('common.confirm'),
        destructive: true,
      });
      if (!ok) return;
    }
    close();
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) void requestClose();
      }}
    >
      <DialogContent
        drawer
        showCloseButton={!saving}
        className={draft.action === 'http' ? 'max-w-2xl' : 'max-w-xl'}
      >
        <DialogHeader>
          <DialogTitle>{t('nav.schedules')}</DialogTitle>
        </DialogHeader>

        <form
          className="flex min-h-0 flex-1 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <DialogBody>
            <fieldset disabled={saving} className="min-w-0 space-y-4">
              <FormSection>
                <div className="space-y-1.5">
                  <Label htmlFor={nameId}>{t('common.name')}</Label>
                  <Input
                    id={nameId}
                    autoFocus
                    maxLength={100}
                    required
                    value={draft.name}
                    onChange={(e) => edit({ ...draft, name: e.target.value })}
                  />
                </div>
                {fixed ? (
                  <div className="rounded-md border border-border/70 bg-card p-3 text-sm">
                    <p className="font-medium">{t(fixed.label)}</p>
                    <p className="mt-1 break-all font-mono text-xs text-muted-foreground">
                      {fixed.description}
                    </p>
                  </div>
                ) : (
                  <label className="block space-y-1.5">
                    <span className="text-sm font-medium">{t('jobs.kind')}</span>
                    <NativeSelect
                      value={draft.action}
                      onChange={(e) => {
                        const action = e.target.value as JobAction;
                        edit({
                          ...draft,
                          action,
                          retain:
                            action === 'log_cleanup'
                              ? 30
                              : draft.action === 'log_cleanup'
                                ? 0
                                : draft.retain,
                          http_requests:
                            action === 'http'
                              ? (draft.http_requests ?? [emptyCall()])
                              : draft.http_requests,
                        });
                      }}
                    >
                      {JOB_ACTIONS.map((action) => (
                        <NativeSelectOption key={action} value={action}>
                          {t(`jobs.${action}`)}
                        </NativeSelectOption>
                      ))}
                    </NativeSelect>
                  </label>
                )}
              </FormSection>

              <FormSection>
                <ScheduleTime
                  expression={draft.expression}
                  timezone={draft.timezone}
                  timing={timing}
                  onZoneChange={(timezone) => edit({ ...draft, timezone })}
                  onChange={(expression) => edit({ ...draft, expression })}
                />
              </FormSection>

              {draft.action === 'shell' && (
                <FormSection>
                  <ScriptPicker
                    filled={!!draft.script}
                    insert={(script) => edit({ ...draft, script })}
                  />
                  <label className="block space-y-1.5">
                    <span className="text-sm font-medium">{t('jobs.shell')}</span>
                    <Textarea
                      spellCheck={false}
                      required
                      className="min-h-48 font-mono"
                      value={draft.script ?? ''}
                      onChange={(e) => edit({ ...draft, script: e.target.value })}
                    />
                  </label>
                  <p className="text-sm text-muted-foreground">{t('jobs.shellHint')}</p>
                </FormSection>
              )}
              {draft.action === 'log_cleanup' && (
                <FormSection>
                  <label className="block space-y-1.5">
                    <span className="text-sm font-medium">{t('jobs.cleanupDays')}</span>
                    <Input
                      type="number"
                      required
                      min={1}
                      max={365}
                      value={draft.retain || ''}
                      onChange={(e) => edit({ ...draft, retain: Number(e.target.value) })}
                    />
                  </label>
                </FormSection>
              )}
              {draft.action === 'cert_renew' && (
                <FormSection>
                  <p className="text-sm text-muted-foreground">{t('jobs.renewHint')}</p>
                </FormSection>
              )}
              {draft.action === 'http' && (
                <FormSection>
                  <CredentialUsername value={draft.name} />
                  <HttpRequests
                    calls={draft.http_requests ?? []}
                    onChange={(http_requests) => edit({ ...draft, http_requests })}
                  />
                </FormSection>
              )}
              {draft.action === 'object_backup' && (
                <FormSection className="space-y-3">
                  {!fixed && (
                    <div className="space-y-2">
                      <Label>{t('bk.scope')}</Label>
                      <NativeSelect
                        aria-label={t('bk.scope')}
                        value={instance ? 'instance_database' : draft.backup_scope || 'panel'}
                        onChange={(e) =>
                          edit({
                            ...draft,
                            backup_scope:
                              e.target.value === 'instance_database' ? 'databases' : e.target.value,
                            instance_database: null,
                            instance_changed: false,
                            directory_excludes: '',
                            install_id: 0,
                            app_missing: false,
                            website_id: 0,
                            website_missing: false,
                            website_database: undefined,
                            include_site_databases: false,
                            target:
                              e.target.value === 'instance_database'
                                ? 'instance'
                                : ['websites', 'databases'].includes(e.target.value)
                                  ? 'selection'
                                  : '',
                            database_targets: null,
                            whole_instance: false,
                            expected: undefined,
                            selection: null,
                            database_name: '',
                          })
                        }
                      >
                        <NativeSelectOption value="panel">{t('bk.scopePanel')}</NativeSelectOption>
                        <NativeSelectOption value="website">
                          {t('bk.scopeWebsite')}
                        </NativeSelectOption>
                        <NativeSelectOption value="websites">
                          {t('jobs.siteSet')}
                        </NativeSelectOption>
                        <NativeSelectOption value="database">
                          {t('bk.scopeDatabase')}
                        </NativeSelectOption>
                        <NativeSelectOption value="instance_database">
                          {t('sql.local')}
                        </NativeSelectOption>
                        <NativeSelectOption value="databases">{t('jobs.dbSet')}</NativeSelectOption>
                        <NativeSelectOption value="compose">
                          {t('bk.scopeCompose')}
                        </NativeSelectOption>
                        <NativeSelectOption value="app">{t('bk.scopeApp')}</NativeSelectOption>
                        <NativeSelectOption value="directory">
                          {t('bk.scopeDirectory')}
                        </NativeSelectOption>
                      </NativeSelect>
                      {directory ? (
                        <DirectoryTarget
                          value={draft.target ?? ''}
                          onChange={(target) => edit({ ...draft, target })}
                        />
                      ) : instance ? (
                        <InstanceDatabaseTarget
                          value={draft.instance_database}
                          changed={draft.instance_changed}
                          onChange={(instance_database) =>
                            edit({ ...draft, instance_database, instance_changed: false })
                          }
                        />
                      ) : databases ? (
                        <DatabaseSetTarget
                          value={draft.database_targets ?? []}
                          onChange={(database_targets) => edit({ ...draft, database_targets })}
                        />
                      ) : multiple ? (
                        <SiteSetTarget draft={draft} edit={edit} />
                      ) : compose ? (
                        <ComposeTarget
                          value={draft.target ?? ''}
                          onChange={(target) => {
                            confirmRevision('');
                            edit({ ...draft, target });
                          }}
                        />
                      ) : draft.backup_scope === 'website' ? (
                        <>
                          {draft.website_missing && (
                            <p role="alert" className="text-xs text-destructive">
                              {draft.target} · {t('bk.selectAgain')}
                            </p>
                          )}
                          <WebsiteTarget
                            id={draft.website_id}
                            database={draft.website_database}
                            onDatabaseChange={(website_database) =>
                              edit({ ...draft, website_database })
                            }
                            domain={draft.website_missing ? '' : (draft.target ?? '')}
                            onChange={(site) =>
                              edit({
                                ...draft,
                                target: site.primary_domain,
                                website_id: site.id,
                                website_missing: false,
                                website_database: undefined,
                              })
                            }
                          />
                        </>
                      ) : draft.backup_scope === 'database' ? (
                        <DatabaseTarget
                          profile={draft.target ?? ''}
                          database={draft.database_name ?? ''}
                          wholeInstance={draft.whole_instance}
                          onChange={(profile, db, connection, whole) =>
                            edit({
                              ...draft,
                              target: profile,
                              database_name: db,
                              whole_instance: whole,
                              expected: connectionOf(connection),
                            })
                          }
                        />
                      ) : (
                        draft.backup_scope === 'app' && (
                          <AppTarget
                            id={draft.install_id}
                            project={full}
                            name={draft.target}
                            onChange={(app) => {
                              selectFull(
                                initial.project_revision && initial.install_id === app.install_id
                                  ? app.install_id
                                  : undefined,
                              );
                              confirmRevision('');
                              edit({
                                ...draft,
                                target: app.name,
                                install_id: app.install_id,
                                app_missing: false,
                              });
                            }}
                          />
                        )
                      )}
                    </div>
                  )}
                  {compose && <ComposePreview plan={stack} disabled={saving} />}
                  {container && (
                    <ProjectOption
                      checked={full}
                      preview={preview}
                      scheduled
                      disabled={saving}
                      onChange={(on) => {
                        selectFull(on ? draft.install_id : undefined);
                        confirmRevision('');
                      }}
                    />
                  )}
                  {changedProject && (
                    <label className="flex cursor-pointer items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/5 p-3 text-sm select-none">
                      <NativeInput
                        type="checkbox"
                        className="mt-0.5 size-4 shrink-0 accent-primary"
                        checked={confirmedRevision === loaded}
                        onChange={(event) =>
                          confirmRevision(event.target.checked && loaded ? loaded : '')
                        }
                      />
                      {t('bk.projectChanged')}
                    </label>
                  )}
                  {directory && (
                    <>
                      <DirectoryStatus plan={plan} />
                      {changed && (
                        <div
                          role="alert"
                          className="rounded-md border border-amber-500/40 bg-amber-500/5 p-3 text-sm"
                        >
                          <p>{t('bk.directoryReplaced')}</p>
                          <label className="mt-2 flex cursor-pointer items-center gap-2 select-none">
                            <NativeInput
                              className="size-4 accent-primary"
                              type="checkbox"
                              checked={accepted === plan.identity}
                              onChange={(e) =>
                                setAccepted(e.target.checked ? (plan.identity ?? '') : '')
                              }
                            />
                            {t('bk.acceptDirectory')}
                          </label>
                        </div>
                      )}
                    </>
                  )}
                  {directory && (
                    <DirectoryExclusions
                      value={draft.directory_excludes ?? ''}
                      onChange={(directory_excludes) => edit({ ...draft, directory_excludes })}
                    />
                  )}
                  <div className="space-y-1.5 border-t border-border/70 pt-3">
                    <Label>{t('bk.storage')}</Label>
                    <StorageSelect
                      targets={targets}
                      value={draft.storage_id ?? 0}
                      onChange={(id) =>
                        edit({
                          ...draft,
                          storage_id: id,
                          mirrors: id ? draft.mirrors?.filter((n) => n !== id) : [],
                          local_retain: -1,
                        })
                      }
                    />
                    {cloud && (
                      <div className="space-y-2 py-2 text-sm">
                        {targets.length > 1 && (
                          <fieldset className="space-y-1">
                            <legend>{t('jobs.mirrors')}</legend>
                            {targets
                              .filter((item) => item.id !== draft.storage_id)
                              .map((item) => (
                                <label key={item.id} className="flex items-center gap-2">
                                  <NativeInput
                                    type="checkbox"
                                    checked={draft.mirrors?.includes(item.id) ?? false}
                                    disabled={
                                      !draft.mirrors?.includes(item.id) &&
                                      (draft.mirrors?.length ?? 0) >= 7
                                    }
                                    onChange={(event) =>
                                      edit({
                                        ...draft,
                                        mirrors: event.target.checked
                                          ? [...(draft.mirrors ?? []), item.id]
                                          : draft.mirrors?.filter((n) => n !== item.id),
                                      })
                                    }
                                  />
                                  {item.name}
                                </label>
                              ))}
                          </fieldset>
                        )}
                        <label className="flex items-center justify-between gap-2">
                          {t('jobs.uploadRetries')}
                          <NativeInput
                            type="number"
                            className="w-24"
                            min={0}
                            max={5}
                            value={draft.retries ?? 0}
                            onChange={(e) => edit({ ...draft, retries: Number(e.target.value) })}
                          />
                        </label>
                      </div>
                    )}
                    <p className="text-xs text-muted-foreground">
                      {t(
                        separate
                          ? 'jobs.perObject'
                          : databases
                            ? 'jobs.dbRetention'
                            : multiple
                              ? draft.include_site_databases
                                ? 'jobs.setPairRetention'
                                : 'jobs.setRetention'
                              : 'jobs.objectHint',
                      )}
                    </p>
                  </div>
                </FormSection>
              )}
              {(draft.action === 'backup' || draft.action === 'object_backup') && (
                <FormSection className="space-y-3">
                  <div className="space-y-1.5">
                    <Label htmlFor={retainId}>
                      {t(separate ? 'jobs.cloudRetain' : 'jobs.retain')}
                    </Label>
                    <Input
                      id={retainId}
                      type="number"
                      required
                      min={0}
                      max={365}
                      value={draft.retain}
                      onChange={(e) => edit({ ...draft, retain: Number(e.target.value) })}
                    />
                  </div>
                  {cloud && (
                    <div className="space-y-3 rounded-md border border-border/70 bg-card p-3">
                      <div className="flex items-center justify-between gap-3">
                        <Label htmlFor={retainId + '-separate'}>{t('jobs.separateLocal')}</Label>
                        <Switch
                          id={retainId + '-separate'}
                          checked={separate}
                          onCheckedChange={(checked) =>
                            edit({ ...draft, local_retain: checked ? 1 : -1 })
                          }
                        />
                      </div>
                      {separate && (
                        <div className="space-y-2">
                          <Label htmlFor={retainId + '-local'}>{t('jobs.localRetain')}</Label>
                          <Input
                            id={retainId + '-local'}
                            type="number"
                            required
                            min={0}
                            max={maxLocal}
                            value={Number.isNaN(local) ? '' : local}
                            aria-invalid={invalidRetention}
                            onChange={(e) =>
                              edit({ ...draft, local_retain: e.target.valueAsNumber })
                            }
                          />
                          <p className="text-xs leading-relaxed text-muted-foreground">
                            {t('jobs.localPolicy')}
                          </p>
                          {invalidRetention ? (
                            <p role="alert" className="text-xs text-destructive">
                              {t('jobs.localRange', { max: maxLocal })}
                            </p>
                          ) : (
                            local === 0 && (
                              <p
                                role="status"
                                className="text-xs font-medium text-amber-800 dark:text-amber-300"
                              >
                                {t('jobs.cloudOnly')}
                              </p>
                            )
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </FormSection>
              )}
              <FormSection>
                <ScheduleNotice
                  value={draft.notice}
                  existing={initial.id ? initial.notice : null}
                  change={(notice) => edit({ ...draft, notice })}
                />
                <div className="flex items-center justify-between gap-3 rounded-md border border-border/70 bg-card px-3.5 py-2.5">
                  <Label htmlFor={enabledId}>{t('common.enabled')}</Label>
                  <Switch
                    id={enabledId}
                    checked={draft.enabled}
                    onCheckedChange={(checked) => edit({ ...draft, enabled: checked })}
                  />
                </div>
              </FormSection>
            </fieldset>
          </DialogBody>
          <DialogFooter className="bg-muted/20">
            <Button
              type="button"
              variant="outline"
              onClick={() => void requestClose()}
              disabled={saving}
            >
              {t('common.cancel')}
            </Button>
            <Button
              type="submit"
              disabled={
                saving || !timing.valid || noSelection || invalidRetention || missingStorage
              }
              aria-busy={saving || undefined}
            >
              {saving && <Spinner />}
              {t('common.save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
