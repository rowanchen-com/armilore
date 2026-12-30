import type { ConfirmFn } from '@/hooks/use-confirm';
import { backupMountLabel, type BackupMount } from '@/lib/apps/instances';
import { api } from '@/lib/api';
import { dbAddress, engines, type Connection } from '@/lib/databases/profiles';
import type { Translate } from '@/lib/i18n';
import type { SubmittedTask } from '@/lib/tasks/status';

export type DatabaseDefaults =
  | { engine: 'mysql'; charset: string; collation: string }
  | {
      engine: 'postgres';
      encoding: string;
      collate: string;
      ctype: string;
      locale?: string | null;
    };

interface AppPlan {
  name: string;
  project_revision: string | null;
  upgrade_image: string | null;
  storage: BackupMount[];
  sha256: string;
  app: {
    package: string;
    install_id: number;
    root: string;
    version: string;
    active: string[];
  };
}

interface DatabasePlan {
  website_id?: number | null;
  database: string;
  profile: string;
  connection: Connection;
  sha256: string;
  existing: { defaults: DatabaseDefaults } | null;
  archived: DatabaseDefaults | null;
}

export interface RestoreRecord {
  id: number;
  scope: string;
  app_root: string | null;
  app_version: string;
  target_name: string;
  current_domain?: string | null;
  database_name: string;
  website_id?: number;
  linked_database?: string | null;
  linked_profile?: string | null;
  website_root?: string | null;
  safety_combined?: boolean;
  sha256: string;
  safety_id: number;
  safety_sha256: string | null;
}

export function defaultsLabel(settings: DatabaseDefaults) {
  if (settings.engine === 'mysql') return settings.charset + ' · ' + settings.collation;
  return [...new Set([settings.encoding, settings.collate, settings.ctype, settings.locale])]
    .filter(Boolean)
    .join(' · ');
}

export async function submitRestore(
  t: Translate,
  confirm: ConfirmFn,
  row: RestoreRecord,
  safety: boolean,
  showService: (app: AppPlan['app']) => void,
  linkedWebsiteId?: number,
) {
  const id = safety ? row.safety_id : row.id;
  const sha256 = safety ? row.safety_sha256 : row.sha256;
  const target = row.current_domain || row.target_name;
  const database = row.database_name;
  const name = database ? target + ' / ' + database : target;
  const path = '/backup-records/' + id;
  const combined = safety ? !!row.safety_combined : !!row.linked_database;
  const plan =
    database || combined ? await api.get<DatabasePlan>(path + '/database-plan') : undefined;
  if (
    !sha256 ||
    (plan &&
      (plan.sha256 !== sha256 ||
        (combined
          ? !plan.website_id ||
            plan.website_id !== row.website_id ||
            plan.profile !== row.linked_profile ||
            plan.database !== row.linked_database
          : !!plan.website_id || plan.database !== database || plan.profile !== target)))
  ) {
    throw new Error(t('bk.planChanged'));
  }
  const missing = !!plan && !plan.existing;
  let projectRevision: string | undefined;
  const lines = ['#' + id + ' · ' + name];
  if (plan) {
    if (combined) {
      if (row.website_root) lines.push(row.website_root);
      lines.push(plan.profile + ' / ' + plan.database, t('bk.pairRestore'));
    }
    const connection = plan.connection;
    lines.push(
      engines[connection.engine].name + ' · ' + connection.username + '@' + dbAddress(connection),
    );
    if (missing) {
      lines.push(
        plan.archived
          ? t('bk.recreateDefaults', { settings: defaultsLabel(plan.archived) })
          : t('bk.recreateDefaults'),
      );
      lines.push(t('bk.recreateHint'));
    } else {
      if (plan.existing && plan.archived) {
        const current = defaultsLabel(plan.existing.defaults);
        const archived = defaultsLabel(plan.archived);
        if (current !== archived) lines.push(t('bk.differentDefaults', { current, archived }));
      }
      if (!combined) lines.push(t('bk.restoreSingle'));
    }
  } else if (row.scope === 'app') {
    const result = await api.get<AppPlan>(path + '/app-plan');
    const { app } = result;
    if (
      result.sha256 !== sha256 ||
      result.name !== target ||
      (row.app_root && app.root !== row.app_root) ||
      (row.app_version && app.version !== row.app_version)
    ) {
      throw new Error(t('bk.planChanged'));
    }
    if (app.active.length) {
      const open = await confirm({
        title: t('bk.appBusy', { name: target }),
        description: t('bk.appBusyHint', { services: app.active.join(', ') }),
        confirmText: t('apps.tab.status'),
      });
      if (open) showService(app);
      return;
    }
    lines.push(app.root);
    if (app.version) lines.push(app.version);
    if (result.upgrade_image) {
      if (!result.project_revision) throw new Error(t('bk.planChanged'));
      projectRevision = result.project_revision;
      lines.push(t('bk.upgradeImage', { image: result.upgrade_image.slice(7, 19) }));
    }
    if (result.storage.length) {
      lines.push(
        result.storage.map((m) => backupMountLabel(t, m)).join('\n'),
        t('bk.restoreStorage'),
      );
    }
    lines.push(t('bk.appSettings'), t('bk.appRestore'));
  } else {
    lines.push(t(row.scope === 'database' ? 'bk.restoreDatabase' : 'bk.restoreDesc'));
  }
  if (safety && row.linked_database && !combined) lines.push(t('bk.filesRecovered'));
  const confirmation = combined && plan ? target + ' / ' + plan.database : database || target;
  if (safety && !missing) lines.unshift(t('bk.recoverHint', { id, name }));
  const accepted = await confirm({
    title: combined
      ? t('bk.restoreTitle', { name: confirmation })
      : missing
        ? t('bk.recreateTitle', { name: database })
        : safety
          ? t('bk.recover')
          : t('bk.restoreTitle', { name }),
    description: lines.join('\n\n'),
    typeToConfirm: confirmation,
    confirmText: t(missing ? 'bk.recreate' : safety ? 'bk.recover' : 'bk.restore'),
    destructive: true,
  });
  if (!accepted) return;
  return api.post<SubmittedTask>(path + '/restore', {
    target_name: target,
    database_name: database,
    whole_instance: row.scope === 'database' && !database,
    database_plan: plan,
    website_confirmation: combined ? confirmation : undefined,
    project_revision: projectRevision,
    linked_website_id: linkedWebsiteId,
    sha256,
  });
}
