import { formTitles } from '@/lib/docker/forms';
import type { MessageKey, Translate } from '@/lib/i18n';

export const ACTION_KEYS: Record<string, MessageKey> = {
  'catalog.refresh': 'apps.syncLocal',
  'catalog.import': 'apps.importStore',
  'extensions-apply': 'apps.fpm.applyPreset',
  'extension-install': 'apps.fpm.installExtension',
  'extension-uninstall': 'apps.fpm.uninstallExtension',
  'files.download': 'fsx.remoteFetch',
  'files.compress': 'fs.compress',
  'files.extract': 'fs.unpack',
  'files.copy': 'fs.copyTask',
  'files.move': 'fs.moveTask',
  'image.check': 'containers.checkImages',
  'image.schedule': 'containers.checkSchedule',
  'backup.create': 'bk.createObject',
  'backup.import_app': 'bk.importApp',
  'backup.database_copy': 'dbCopy.title',
  'backup.sql_import': 'sqlImport.title',
  'backup.drop_database': 'sql.drop',
  'backup.restore': 'bk.restore',
  'backup.retrieve': 'bk.retrieve',
  'backup.verify_remote': 'bk.verifyCloud',
  'backup.release_local': 'bk.releaseLocal',
  release_local: 'bk.releaseLocal',
  object_backup: 'jobs.object_backup',
  http: 'jobs.http',
  shell: 'jobs.shell',
  log_cleanup: 'jobs.log_cleanup',
  cert_renew: 'jobs.cert_renew',
  'http.read': 'jobs.httpRead',
  'backup.upload': 'jobs.reupload',
  'database.backup': 'jobs.dbSet',
  'redis.create': 'kv.create',
  'redis.update': 'kv.edit',
  'redis.rename': 'kv.rename',
  'redis.expire': 'kv.expire',
  'redis.delete': 'kv.delete',
  'redis.clear': 'kv.clear',
  'website.backup': 'jobs.siteSet',
  'website.batch': 'siteBatch.title',
  'website.batch.create': 'siteBatch.create',
  'website.batch.group': 'siteGroup.move',
  'website.group.save': 'siteGroup.save',
  'website.favorite': 'web.favorite',
  'website.unfavorite': 'web.unfavorite',
  'website.group.delete': 'siteGroup.delete',
  'website.batch.enable': 'siteBatch.enable',
  'website.batch.disable': 'siteBatch.disable',
  'website.batch.php': 'siteBatch.php',
  'website.batch.certificate': 'siteBatch.certificate',
  'website.batch.https': 'web.redirect',
  'website.batch.http': 'siteBatch.http',
  'website.batch.apply': 'web.apply',
  'website.batch.maintenance': 'maint.started',
  'website.batch.resume': 'maint.ended',
  'website.batch.delete': 'siteBatch.delete',
  'website.clone': 'clone.title',
  'project.release': 'project.prepare',
  prepare_release: 'project.prepare',
  clone: 'clone.action',
  maintenance_start: 'maint.started',
  maintenance_end: 'maint.ended',
  maintenance_update: 'maint.updated',
  page_cache_refresh: 'pageCache.refresh',
  'acme.issue': 'acme.issue',
  'acme.deploy': 'acme.deploy',
  'acme.policy': 'acme.policy',
  create_user: 'sql.user',
  provision: 'acct.provision',
  user: 'sql.user',
  password: 'sql.password',
  drop: 'sql.drop',
  'drop-user': 'acct.drop',
  grant: 'sql.grant',
  revoke: 'sql.revoke',
  'sql.disconnect': 'diag.disconnect',
  'sql.count': 'tableOps.count',
  'sql.analyze': 'tableOps.analyze',
  'sql.vacuum': 'tableOps.vacuum',
  'sql.vacuum_full': 'tableOps.full',
  'sql.repack': 'tableOps.repack',
  'sql.optimize': 'tableOps.optimize',
  'sql.repair': 'tableOps.repair',
  'sql.grant': 'sql.grant',
  'sql.revoke': 'sql.revoke',
  'sql.password': 'sql.password',
  'sql.lock': 'acct.lock',
  'sql.unlock': 'acct.unlock',
  'sql.drop_user': 'acct.drop',
  pause: 'jobs.pause',
  'container.commit': 'containers.commit',
  'template.create': 'dk.tpl.create',
  'template.update': 'dk.tpl.edit',
  'template.delete': 'dk.tpl.delete',
  'template.batch_delete': 'dk.tpl.batchDelete',
  'template.import': 'dk.tpl.importTitle',
  'logs.export': 'logs.exportRange',
  apply: 'logs.act.apply',
  clear_access: 'logs.act.clearAccess',
  clear_log: 'logs.act.clearLog',
  clear_operations: 'logs.act.clearOperations',
  clear_system: 'logs.act.clearSystem',
  clear_tasks: 'logs.act.clearTasks',
  clear_website: 'logs.act.clearWebsite',
  confirm: 'logs.act.confirm',
  create: 'logs.act.create',
  create_key: 'logs.act.createKey',
  delete: 'logs.act.delete',
  delete_key: 'logs.act.deleteKey',
  delete_profile: 'logs.act.deleteProfile',
  disable_key: 'logs.act.disableKey',
  download: 'logs.act.download',
  enable_key: 'logs.act.enableKey',
  install: 'logs.act.install',
  kill_process: 'logs.act.killProcess',
  login: 'logs.act.login',
  logs: 'logs.act.viewLogs',
  probe: 'logs.act.probe',
  probe_all: 'logs.act.probeAll',
  quick_apps: 'logs.act.quickApps',
  rebuild: 'logs.act.rebuild',
  rollback: 'apps.rollback',
  reload: 'logs.act.reload',
  restart: 'logs.act.restart',
  restore: 'logs.act.restore',
  purge: 'fs.purge',
  revert: 'logs.act.revert',
  root_password: 'logs.act.rootPassword',
  save: 'logs.act.save',
  save_profile: 'logs.act.saveProfile',
  start: 'logs.act.start',
  stop: 'logs.act.stop',
  sync: 'logs.act.sync',
  test_profile: 'logs.act.testProfile',
  thresholds: 'logs.act.thresholds',
  toggle: 'logs.act.toggle',
  uninstall: 'logs.act.uninstall',
  update: 'logs.act.update',
  upgrade: 'logs.act.upgrade',
  upgrade_start: 'logs.act.upgradeStart',
  upgrade_restored: 'set.updateRestored',
  verify: 'logs.act.verify',
  verify_local: 'bk.verifyLocal',
};

const actionLabels: Record<string, MessageKey> = {
  ...ACTION_KEYS,
  ...formTitles,
  install: 'apps.install',
  sync: 'apps.syncStore',
  upgrade: 'apps.upgrade',
  uninstall: 'apps.uninstall',
  reconfigure: 'containers.reconfigure',
  start: 'apps.start',
  stop: 'apps.stop',
  restart: 'apps.restart',
  reload: 'apps.reload',
  pause: 'containers.pause',
  unpause: 'containers.unpause',
  kill: 'containers.kill',
  remove: 'common.delete',
  'compose.save': 'common.save',
  'compose.up': 'containers.up',
  'compose.apply': 'containers.saveDeploy',
  'compose.rollout': 'containers.rollout',
  'compose.recover': 'containers.recoverService',
  'compose.dismiss': 'containers.dismissRecovery',
  'compose.reverting': 'containers.revertingService',
  'compose.start': 'containers.start',
  'compose.service.start': 'containers.startService',
  'compose.service.stop': 'containers.stopService',
  'compose.service.restart': 'containers.restartService',
  'compose.deploying': 'containers.deploying',
  'compose.validating': 'containers.validating',
  'compose.writing': 'containers.writing',
  'compose.restoring': 'containers.restoring',
  'compose.pull': 'containers.pull',
  'compose.stop': 'containers.stop',
  'compose.restart': 'containers.restart',
  'compose.down': 'containers.down',
  'compose.remove': 'containers.archiveProject',
  'image.push': 'dk.push',
  'image.load': 'containers.imageLoad',
  'image.save': 'containers.imageSave',
  'image.build': 'containers.imageBuild',
  'docker.setup': 'dk.setup',
  'network.remove': 'common.delete',
  'volume.remove': 'common.delete',
  'volume.backup': 'containers.volumeBackup',
  'volume.restore': 'containers.volumeRestore',
  'volume.switch': 'containers.switchVolume',
  'volume.discard': 'containers.discardSnapshot',
  'volume.verify': 'containers.verifySnapshot',
  replace: 'containers.replace',
  'container.replace': 'containers.rebuild',
  'container.rollback': 'containers.rollback',
  'container.finish': 'containers.finish',
  'container.preparing': 'containers.preparing',
  'container.switching': 'containers.switching',
  'container.checking': 'containers.checking',
  'container.restoring': 'containers.restoring',
  'container.restored': 'containers.restored',
  'container.finished': 'containers.finished',
  'container.current': 'containers.currentImage',
  'container.ready': 'containers.ready',
  'container.remove': 'common.delete',
  'image.remove': 'common.delete',
  'builder.prune': 'containers.pruneCache',
  'image.prune': 'dk.pruneImages',
  'network.prune': 'dk.pruneNetworks',
  'volume.prune': 'dk.pruneVolumes',
  'container.prune': 'dk.pruneContainers',
};

export const taskStatusLabels = {
  all: 'tasks.all',
  running: 'tasks.running',
  success: 'tasks.success',
  partial: 'status.partial',
  failed: 'tasks.failed',
  interrupted: 'tasks.interrupted',
  cancelled: 'status.cancelled',
} as const;

const knownActions = Object.keys(actionLabels).flatMap((name) => [name, 'batch.' + name]);

export function matchingTaskActions(term: string, t: Translate, names = knownActions) {
  const lower = term.toLowerCase();
  return names.filter(
    (name) =>
      !name.toLowerCase().includes(lower) && taskAction(name, t).toLowerCase().includes(lower),
  );
}

export function backupLabel(label: string, t: Translate) {
  const scopes: Record<string, MessageKey> = {
    database: 'bk.scopeDatabase',
    instance: 'bk.instance',
    directory: 'bk.scopeDirectory',
    website: 'bk.scopeWebsite',
    app: 'bk.scopeApp',
    compose: 'bk.scopeCompose',
  };
  if (label === 'panel') return t('bk.scopePanel');
  return label.replace(
    /^(database|instance|website|app|compose|directory) · /,
    (_, scope: string) => t(scopes[scope]) + ' · ',
  );
}

export function taskTarget(
  task: { action: string; target: string; package: string },
  t: Translate,
) {
  if (task.action === 'backup.create' || task.action === 'backup.drop_database')
    return backupLabel(task.target, t);
  if (task.action !== 'website.batch') return task.target || task.package;
  return task.target.replace(/^(\w+) · /, (prefix, verb: string) => {
    const key = ACTION_KEYS['website.batch.' + verb];
    return key ? t(key) + ' · ' : prefix;
  });
}

export function isReplacementBatch(action: string) {
  return ['batch.replace', 'batch.container.finish', 'batch.container.rollback'].includes(action);
}

export function taskAction(action: string, t: Translate) {
  const op = action.replace(/^batch\./, '');
  if (!Object.hasOwn(actionLabels, op)) return action;
  const label = t(actionLabels[op]);
  return op === action ? label : t('tasks.batchAction', { action: label });
}

const completionLabels: Record<string, MessageKey> = {
  install: 'tasks.completed.install',
  upgrade: 'tasks.completed.upgrade',
  uninstall: 'tasks.completed.uninstall',
  rebuild: 'tasks.completed.rebuild',
  rollback: 'tasks.completed.rollback',
};

export function taskCompletion(action: string, t: Translate) {
  return Object.hasOwn(completionLabels, action)
    ? t(completionLabels[action])
    : t('tasks.completed.action', { action: taskAction(action, t) });
}
