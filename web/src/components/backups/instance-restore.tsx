import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { ArrowCounterClockwise, ArrowsClockwise, CloudArrowDown } from '@phosphor-icons/react';
import { AppDialog } from '@/components/apps/app-dialog';
import type { SubmittedTask } from '@/lib/tasks/status';
import { useSqlInstances } from '@/components/databases/use-sql-instances';
import { Button } from '@/components/ui/button';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Input } from '@/components/ui/input';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import {
  matchesInstanceSource,
  instanceSource,
  type InstanceSource,
} from '@/lib/databases/instance';
import { formatBytes, formatTimestamp } from '@/lib/format';
import type { BackupRecord } from './backup-record';
import { defaultsLabel } from './restore';
import { useInstanceRestorePlan } from './use-instance-restore-plan';

export function InstanceRestore({
  record,
  close,
  onSubmitted,
}: {
  record: BackupRecord;
  close: () => void;
  onSubmitted: (job: SubmittedTask) => void;
}) {
  const { t } = useI18n();
  const { instances, loading, error: instanceError, refresh: reload } = useSqlInstances();
  const [chosen, choose] = useState<InstanceSource>();
  const original = record.instance_source;
  const { choices, app } = useMemo(() => {
    const choices = instances?.filter(
      (item) => item.package === original?.package && item.sql_backup_engine === original.engine,
    );
    const app = choices?.find((item) => matchesInstanceSource(item, chosen ?? original));
    return { choices, app };
  }, [instances, original, chosen]);
  const [database, setDatabase] = useState(record.database_name);
  const [generation, refresh] = useState(0);
  const [confirmation, confirm] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const { valid, loadError, current } = useInstanceRestorePlan(record, app, database, generation);
  const suggested = record.database_name.slice(0, 55).replace(/[^a-z0-9_]/gi, '_') + '_restore';

  function select(name: string) {
    setDatabase(name);
    setError('');
    confirm('');
    refresh((n) => n + 1);
  }

  const plan = !loading && !instanceError && !error ? current : undefined;
  const blocked = !plan || plan.occupied || !!plan.conflict || plan.sessions > 0;
  async function submit() {
    if (!plan || blocked || busy || confirmation !== database) return;
    setBusy(true);
    try {
      const result = await api.post<SubmittedTask>(
        '/backup-records/' + record.id + '/instance-restore',
        {
          selection: plan.selection,
          revision: plan.revision,
          confirmation,
        },
      );
      close();
      onSubmitted(result);
    } catch (err) {
      confirm('');
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <AppDialog title={t('bk.restore') + ' · ' + original?.package} onClose={close} busy={busy}>
      <div className="min-h-0 space-y-4 overflow-y-auto px-5 py-4">
        <div className="grid gap-1 rounded-lg border bg-muted/30 px-3 py-2.5">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
            <span className="min-w-0 wrap-anywhere">
              {t('dbCopy.source')} ·{' '}
              <strong>
                {record.target_name} / {record.database_name}
              </strong>{' '}
              · {record.app_version}
            </span>
            <span className="text-xs text-muted-foreground">
              {formatTimestamp(record.created_at)} · {formatBytes(record.size)}
            </span>
          </div>
          <span className="font-mono text-xs wrap-anywhere text-muted-foreground">
            {record.filename}
          </span>
          {(plan?.retrieve ?? !record.local) && (
            <p className="mt-1 flex items-start gap-2 text-xs">
              <CloudArrowDown className="size-4 shrink-0" />
              <span className="wrap-anywhere">
                {t('bk.instanceFetch', { storage: record.storage_name })}
              </span>
            </p>
          )}
        </div>
        <fieldset disabled={busy} className="min-w-0 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-1">
            <label htmlFor="instance-restore-instance" className="font-medium">
              {t('bk.instanceDestination')}
            </label>
            <Button
              type="button"
              size="xs"
              variant="link"
              disabled={loading}
              onClick={() => {
                select(database);
                reload();
              }}
            >
              <ArrowsClockwise className="size-3.5" />
              {t('common.refresh')}
            </Button>
          </div>
          <NativeSelect
            id="instance-restore-instance"
            value={app?.install_id ?? ''}
            disabled={loading || !choices?.length || !!instanceError}
            onChange={(event) => {
              const selected = choices?.find(
                (item) => item.install_id === Number(event.target.value),
              );
              if (!selected) return;
              choose(instanceSource(selected, selected.sql_backup_engine));
              select(database);
            }}
          >
            <NativeSelectOption value="" disabled>
              {loading || (!instances && !instanceError)
                ? t('common.loading')
                : t('jobs.pickInstance')}
            </NativeSelectOption>
            {choices?.map((item) => (
              <NativeSelectOption key={item.install_id} value={item.install_id}>
                {item.name} #{item.install_id} · {item.app_name} {item.version}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          {instanceError ? (
            <p role="alert" className="wrap-anywhere text-xs text-destructive">
              {instanceError}
            </p>
          ) : choices && !choices.length ? (
            <p className="text-xs text-muted-foreground">
              {t('bk.instanceAbsent', {
                package: original?.package ?? '',
                version: record.app_version,
              })}
              {original && (
                <Link
                  to={'/apps?tab=container&q=' + encodeURIComponent(original.package)}
                  className="ms-2 inline-block text-primary hover:underline"
                >
                  {t('siteLink.installDatabase')}
                </Link>
              )}
            </p>
          ) : (
            !app &&
            choices && <p className="text-xs text-muted-foreground">{t('bk.instanceChoose')}</p>
          )}
          {app && !matchesInstanceSource(app, original) && (
            <p className="text-xs leading-relaxed text-amber-800 dark:text-amber-300">
              {t('bk.instanceSwitch')}
            </p>
          )}
        </fieldset>
        {app && !instanceError && (
          <fieldset disabled={busy} className="min-w-0 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-1">
              <label htmlFor="instance-restore-target" className="font-medium">
                {t('sqlImport.target')}
              </label>
              <Button
                size="xs"
                variant="link"
                type="button"
                onClick={() =>
                  select(database === record.database_name ? suggested : record.database_name)
                }
              >
                {database === record.database_name
                  ? t('bk.instanceAlternate')
                  : t('bk.instanceOriginal')}
              </Button>
            </div>
            <div className="flex items-center gap-2">
              <Input
                id="instance-restore-target"
                className="min-w-0 flex-1 font-mono"
                value={database}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => select(event.target.value)}
                aria-invalid={!valid}
              />
              <Button
                type="button"
                variant="outline"
                size="icon"
                aria-label={t('common.refresh')}
                onClick={() => select(database)}
              >
                <ArrowsClockwise className="size-4" />
              </Button>
            </div>
            <div aria-live="polite" className="space-y-1 text-xs leading-relaxed">
              {!valid ? (
                <p className="text-destructive">
                  {t('dbCopy.profileName', { count: original?.engine === 'postgres' ? 63 : 64 })}
                </p>
              ) : error || loadError ? (
                <p className="wrap-anywhere text-destructive">{error || loadError}</p>
              ) : !plan ? (
                <p className="text-muted-foreground">{t('common.loading')}</p>
              ) : (
                <>
                  <div className="mt-2 grid gap-1 rounded-md border bg-muted/20 px-3 py-2 text-muted-foreground">
                    <p className="wrap-anywhere">
                      {plan.inventory.version} → {plan.server_version}
                    </p>
                    <p className="text-foreground tabular-nums">
                      {t('bk.instanceTotals', plan.inventory.objects)}
                    </p>
                  </div>
                  {plan.occupied && (
                    <p className="font-medium text-destructive">{t('bk.instanceOccupied')}</p>
                  )}
                  {plan.sessions > 0 && (
                    <p className="text-destructive">
                      {t('dbRemoval.sessions')} · {plan.sessions} — {t('dbRemoval.pause')}
                    </p>
                  )}
                  {plan.conflict === 'version' && (
                    <p className="text-destructive">{t('bk.instanceOlder')}</p>
                  )}
                  {plan.conflict === 'case_mode' && (
                    <p className="text-destructive">{t('bk.instanceCase')}</p>
                  )}
                  {plan.conflict === 'defaults' && plan.existing && (
                    <p className="wrap-anywhere text-destructive">
                      {t('bk.instanceSettings', {
                        current: defaultsLabel(plan.existing.defaults),
                        archived: defaultsLabel(plan.archived),
                      })}
                    </p>
                  )}
                  {!blocked && (
                    <>
                      <p className="font-medium">
                        {t(plan.existing ? 'bk.instanceEmpty' : 'bk.instanceCreate', {
                          name: database,
                        })}
                      </p>
                      <p className="text-muted-foreground">{defaultsLabel(plan.archived)}</p>
                      <p className="text-muted-foreground">{t('bk.restoreInstanceHint')}</p>
                    </>
                  )}
                  {plan.sites.length > 0 && (
                    <p className="wrap-anywhere">
                      {t('nav.websites')} · {plan.sites.join(', ')}
                    </p>
                  )}
                  {plan.schedules.length > 0 && (
                    <p className="wrap-anywhere">
                      {t('nav.schedules')} · {plan.schedules.join(', ')}
                    </p>
                  )}
                </>
              )}
            </div>
          </fieldset>
        )}
        {!blocked && (
          <label className="grid gap-2 wrap-anywhere">
            {t('common.typeToConfirm', { text: database })}
            <Input
              disabled={busy}
              autoComplete="off"
              spellCheck={false}
              value={confirmation}
              onChange={(e) => confirm(e.target.value)}
            />
          </label>
        )}
      </div>
      <div className="flex flex-wrap justify-end gap-2 border-t px-5 py-3">
        <Button variant="outline" disabled={busy} onClick={close}>
          {t('common.cancel')}
        </Button>
        <Button
          disabled={busy || blocked || confirmation !== database}
          onClick={() => void submit()}
        >
          <ArrowCounterClockwise className="size-4" />
          {t(plan?.retrieve ? 'bk.instanceFetchRestore' : 'bk.restore')}
        </Button>
      </div>
    </AppDialog>
  );
}
