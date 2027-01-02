import {
  archiveLog,
  archiveReport,
  archiveProgress,
  commitReport,
} from '@/lib/docker/image-archive';
import { checkLog } from '@/lib/docker/image-check';
import { panelErrorKey } from '@/lib/api';
import { formatBytes, formatRemaining, formatShortTime, formatSpeed } from '@/lib/format';
import type { MessageKey, Translate } from '@/lib/i18n';
import { backupLabel, taskAction } from './actions';

// Keep unrecognized engine events and command output intact.
const acmeStages: Record<string, MessageKey> = {
  queued: 'status.queued',
  webroot: 'acme.webroot',
  account: 'acme.connect',
  validating: 'acme.validating',
  validated: 'acme.validated',
  dns_cleanup: 'acme.checkTxt',
  finalizing: 'acme.finalizing',
  deploying: 'acme.deploying',
  site: 'acme.site',
  applied: 'web.applySuccess',
  complete: 'acme.complete',
};

const releaseStages: Record<string, MessageKey> = {
  fetch: 'project.fetch',
  stage: 'project.stage',
  start: 'logs.act.start',
  health: 'project.health',
  ready: 'project.ready',
  cancelled: 'status.cancelled',
  failed: 'status.failed',
};

const cloneStages: Record<string, MessageKey> = {
  start: 'clone.title',
  check: 'clone.check',
  directory: 'clone.directory',
  schema: 'clone.schema',
  reserve: 'clone.reserve',
  database: 'clone.database',
  apply: 'clone.apply',
  cancelled: 'status.cancelled',
  enabled: 'common.enabled',
  disabled: 'clone.disabled',
  retained: 'clone.retained',
};

const backupStages: Record<string, MessageKey> = {
  site_files: 'bk.pairFiles',
  site_sql: 'bk.pairSql',
  site_pack: 'bk.pairPack',
  site_apply: 'bk.pairApply',
  drop_database: 'sql.drop',
  dropping: 'dbRemoval.dropping',
  dropped: 'dbRemoval.done',
  queued: 'jobs.queued',
  create: 'bk.createObject',
  import_app: 'bk.importApp',
  restore: 'bk.restore',
  retrieve: 'bk.retrieve',
  upload: 'jobs.reupload',
  retrieved: 'bk.retrieved',
  checking_remote: 'bk.verifyCloud',
  verify_remote: 'bk.verifyCloud',
  release_local: 'bk.releaseLocal',
  verified_remote: 'bk.cloudVerified',
  released: 'bk.localReleased',
  archived: 'jobs.object_backup',
  uploaded: 'jobs.uploadReady',
  restored: 'bk.restored',
  checking: 'apps.checkDirectory',
  stopping: 'apps.stoppingForBackup',
  resuming: 'bk.resuming',
  resumed: 'bk.resumed',
  resume_failed: 'bk.resumeFailed',
  archiving: 'apps.archivingProject',
  ready: 'apps.projectBackupReady',
  verifying: 'bk.verifying',
  unpacking: 'bk.unpacking',
  safeguard: 'bk.safeguard',
  recreating: 'bk.recreating',
  recreated: 'bk.recreated',
  importing: 'bk.importing',
  database_copy: 'dbCopy.title',
  copy_export: 'dbCopy.export',
  copy_count: 'dbCopy.count',
  copy_rows: 'dbCopy.rows',
  copy_create: 'dbCopy.create',
  copy_verify: 'dbCopy.verify',
  instance_verify: 'bk.instanceCheck',
  instance_verified: 'bk.instanceChecked',
  copy_done: 'dbCopy.done',
  sql_import: 'sqlImport.title',
  sql_backup: 'sqlImport.backup',
  sql_check: 'sqlImport.check',
  sql_sha256: 'sqlImport.sha256',
  sql_verified: 'fs.digestMatches',
  sql_done: 'sqlImport.done',
  applying: 'bk.applying',
  partial: 'jobs.uploadFailed',
};

const fileStages: Record<string, MessageKey> = {
  scanning: 'fs.packScan',
  packing: 'fs.packing',
  checking: 'fs.packCheck',
  changed: 'fs.packChanged',
  unsupported: 'fs.packUnsupported',
  tool: 'fs.packTool',
  packfailed: 'fs.packFailed',
  queued: 'jobs.queued',
  connecting: 'fs.fetchConnecting',
  recovering: 'fs.fetchRecovering',
  recovered: 'fs.fetchRecovered',
  restorefailed: 'fs.fetchRestoreFailed',
  checkpoint: 'fs.fetchCheckpoint',
  checkingprefix: 'fs.fetchCheckingPrefix',
  running: 'fs.fetchRunning',
  resumed: 'fs.fetchResumed',
  waiting: 'fs.fetchWaiting',
  restarted: 'fs.fetchRestarted',
  saving: 'fs.uploadFinishing',
  saved: 'fs.fetchSaved',
  cancelled: 'status.cancelled',
  network: 'common.networkError',
  stalled: 'fs.fetchStalled',
  protocol: 'fs.fetchProtocol',
  certificate: 'jobs.httpTls',
  blocked: 'jobs.httpBlocked',
  space: 'fs.uploadSpace',
  disk: 'fs.fetchDisk',
  conflict: 'fs.fetchConflict',
  checksum: 'fs.fetchMismatch',
  failed: 'common.failed',
};

const extractStages: Record<string, MessageKey> = {
  queued: 'jobs.queued',
  scan: 'fs.unpackScan',
  running: 'fs.unpackRunning',
  checking: 'fs.unpackChecking',
  changed: 'fs.packConflict',
  space: 'fs.uploadSpace',
  timeout: 'status.timeout',
  conflict: 'fs.unpackConflict',
  cancelled: 'status.cancelled',
};

function extractLog(output: string, t: Translate) {
  return output
    .replace(/^\[armilore\] task interrupted .+$/gm, t('fs.outputInterrupted'))
    .replace(/^\[extract (\w+)\](?: (.*))?$/gm, (line: string, key: string, detail = '') => {
      if (key === 'saved') {
        const [count, bytes] = detail.split(' ');
        return t('fs.unpackSaved', { count, size: formatBytes(Number(bytes)) });
      }
      if (key === 'source' || key === 'failed') {
        let text = detail;
        try {
          const message: unknown = JSON.parse(detail);
          if (typeof message === 'string') text = message;
        } catch {
          // The first or last log line can be truncated.
        }
        return t(key === 'source' ? 'fs.unpackSource' : 'fs.unpackFailed') + ' · ' + text;
      }
      return Object.hasOwn(extractStages, key) ? t(extractStages[key]) : line;
    })
    .trim();
}

const httpStages: Record<string, MessageKey> = {
  start: 'jobs.httpStart',
  ok: 'common.success',
  error: 'common.failed',
  mismatch: 'jobs.httpMismatch',
  redirect: 'jobs.httpRedirect',
  summary: 'jobs.httpSummary',
  timeout: 'status.timeout',
  blocked: 'jobs.httpBlocked',
  large: 'jobs.httpLarge',
  tls: 'jobs.httpTls',
  dns: 'jobs.httpDns',
  network: 'common.networkError',
  cancelled: 'jobs.httpCancelled',
};

const maintenanceStages: Record<string, MessageKey> = {
  start: 'tableOps.start',
  running: 'status.running',
  rows: 'tableOps.count',
  ok: 'common.success',
  error: 'common.failed',
  done: 'common.success',
  failed: 'common.failed',
  unknown: 'tasks.interrupted',
  halted: 'tableOps.halted',
  cancelled: 'tableOps.cancelled',
};

const verificationStates: Record<string, MessageKey> = {
  running: 'apps.status.running',
  stopped: 'apps.status.stopped',
  installed: 'apps.status.installed',
  absent: 'apps.status.absent',
  starting: 'apps.status.starting',
  paused: 'apps.status.paused',
  error: 'apps.status.error',
  unknown: 'sysx.unknown',
};

function verificationLine(line: string, detail: string, t: Translate) {
  const state = (value: string) =>
    Object.hasOwn(verificationStates, value) ? t(verificationStates[value]) : value;
  if (detail === 'running') return t('tasks.verify.containerRunning');
  if (detail === 'stopped') return t('tasks.verify.containerStopped');
  if (Object.hasOwn(verificationStates, detail))
    return t('tasks.verify.status', { status: state(detail) });
  if (detail === 'Image changed. Retaining the prior deployment for rollback.')
    return t('tasks.verify.imageChanged');

  const target = /^(.+?): expected (\S+), observed (.+)$/.exec(detail);
  if (target) {
    const [, name, expected, actual] = target;
    // Keep catalog::runner::meets_expectation semantics for installed instances.
    if (
      expected === actual ||
      (expected === 'installed' && (actual === 'running' || actual === 'stopped'))
    ) {
      switch (actual) {
        case 'absent':
          return t('tasks.verify.removed', { target: name });
        case 'running':
          return t('tasks.verify.running', { target: name });
        case 'stopped':
          return t('tasks.verify.stopped', { target: name });
        case 'installed':
          return t('tasks.verify.installed', { target: name });
        default:
          return t('tasks.verify.matched', { target: name, status: state(actual) });
      }
    }
    return t('tasks.verify.target', {
      target: name,
      expected: state(expected),
      actual: state(actual),
    });
  }

  // The runner omits the target for version checks. Tags are literal, not service states.
  const version = /^expected (.+?), observed (.+)$/.exec(detail);
  if (version) {
    if (version[1] === version[2]) return t('tasks.verify.versionMatched', { version: version[1] });
    return t('tasks.verify.version', {
      expected: version[1],
      actual: version[2] === 'unknown' ? t('sysx.unknown') : version[2],
    });
  }
  return line;
}

export function taskOutput(raw: string, t: Translate, action?: string) {
  const output = raw
    .replace(/^\[progress\] \d+(?:\r?\n|$)/gm, '')
    .replace(/^Container and persistent host directories removed \((.+)\)$/gm, (_, path: string) =>
      t('tasks.containerRemoved', { path }),
    )
    .replace(
      /^Container removed; persistent host directories preserved under (.+)$/gm,
      (_, path: string) => t('tasks.containerPreserved', { path }),
    )
    .replace(/^\[verify\] (.+)$/gm, (line, detail: string) => verificationLine(line, detail, t));
  if (action === 'image.load' || action === 'image.save') {
    const image = archiveReport(output);
    return image ? archiveLog(image, t) : archiveProgress(output, t);
  }
  if (action === 'files.extract') return extractLog(output, t);
  const archive = action === 'files.compress';
  if (output.startsWith('[fetch '))
    return output
      .replace(
        /^\[armilore\] task interrupted .+$/gm,
        t(archive ? 'fs.outputInterrupted' : 'fs.fetchInterrupted'),
      )
      .replace(/^\[fetch (\w+)\](?: (.*))?$/gm, (line: string, key: string, detail = '') => {
        if (key === 'revision') return '';
        if (archive && key === 'conflict') return t('fs.packExists');
        if (key === 'attempt') return Number(detail) > 1 ? t('fs.fetchAttempt', { n: detail }) : '';
        if (key === 'retry') return t('fs.fetchRetry', { seconds: detail });
        if (key === 'http') return t('fs.fetchHttp', { code: detail });
        if (key === 'sha256') return 'SHA-256  ' + detail;
        if (key === 'checkingprefix' && detail) {
          const [verified, size] = detail.split(' ').map(Number);
          return (
            t('fs.fetchCheckingPrefix') + ' ' + formatBytes(verified) + ' / ' + formatBytes(size)
          );
        }
        if (key === 'bytes') {
          const [written, total, speed] = detail.split(' ');
          const amount =
            formatBytes(Number(written)) +
            (total === '-' ? '' : ' / ' + formatBytes(Number(total)));
          const rate = Number(speed);
          if (!rate) return amount;
          const transfer = amount + '  ·  ' + formatSpeed(rate);
          if (action !== 'files.download' || total === '-' || Number(written) >= Number(total))
            return transfer;
          const seconds = Math.ceil((Number(total) - Number(written)) / rate);
          return transfer + '  ·  ' + t('fs.uploadRemaining', { time: formatRemaining(seconds) });
        }
        return Object.hasOwn(fileStages, key) ? t(fileStages[key]) : line;
      })
      .trim();
  if (output.startsWith('[maintenance '))
    return output
      .replace(/^\[maintenance queued\] .*\n/gm, '')
      .replace(/^\[maintenance (\w+)\]/gm, (line: string, key: string) =>
        Object.hasOwn(maintenanceStages, key) ? t(maintenanceStages[key]) : line,
      );
  if (output.startsWith('[http '))
    return output.replace(/^\[http (\w+)\]/gm, (line: string, key: string) =>
      Object.hasOwn(httpStages, key) ? t(httpStages[key]) : line,
    );
  if (output.startsWith('[images] ') || output.includes('\n[image] ')) return checkLog(output, t);
  if (output.startsWith('[backup ') || output.includes('\n[backup '))
    return output.replace(
      /^\[backup (\w+)\](?: (.*))?$/gm,
      (line: string, stage: string, detail?: string) => {
        if (stage === 'queued' && detail) return t('jobs.queued') + '  ' + backupLabel(detail, t);
        if (stage === 'safety' && detail && /^\d+$/.test(detail))
          return t('bk.safety', { id: Number(detail) });
        if (stage === 'sql_preparing' && detail && /^\d+ \d+$/.test(detail)) {
          const [done, total] = detail.split(' ').map(Number);
          return t('fs.preparingImport') + '  ' + formatBytes(done) + ' / ' + formatBytes(total);
        }
        if (stage === 'sql_mismatch' && detail && /^[a-f\d]{64} [a-f\d]{64}$/i.test(detail)) {
          const [expected, actual] = detail.split(' ');
          return t('fs.importMismatch', { expected, actual });
        }
        return Object.hasOwn(backupStages, stage)
          ? [t(backupStages[stage]), detail].filter(Boolean).join('  ')
          : line;
      },
    );
  if (output.startsWith('[release '))
    return output.replace(
      /^\[release (\w+)\](?: (.*))?$/gm,
      (line: string, stage: string, detail?: string) => {
        if (!Object.hasOwn(releaseStages, stage)) return line;
        if (stage === 'ready') return t(releaseStages.ready);
        const key = stage === 'failed' && detail && panelErrorKey(detail.split(': ')[0]);
        return [t(releaseStages[stage]), key ? t(key) : detail].filter(Boolean).join('  ');
      },
    );
  if (output.startsWith('[clone '))
    return output.replace(
      /^\[clone (\w+)\](?: (.*))?$/gm,
      (line: string, stage: string, detail?: string) => {
        if (stage === 'skipped' && detail && /^\d+$/.test(detail))
          return t('clone.skipped', { count: detail });
        if ((stage === 'files' || stage === 'scan') && detail && /^\d+ \d+$/.test(detail)) {
          const [count, bytes] = detail.split(' ');
          return t(stage === 'scan' ? 'clone.scan' : 'clone.copied', {
            count,
            size: formatBytes(Number(bytes)),
          });
        }
        return Object.hasOwn(cloneStages, stage)
          ? [t(cloneStages[stage]), detail].filter(Boolean).join('  ')
          : line;
      },
    );
  if (output.startsWith('[acme '))
    return output.replace(
      /^\[acme (\d+)\] (\w+)(?: (.*))?$/gm,
      (line: string, stamp: string, stage: string, detail?: string) =>
        Object.hasOwn(acmeStages, stage)
          ? [formatShortTime(Number(stamp)), t(acmeStages[stage]), detail]
              .filter(Boolean)
              .join('  ')
          : line,
    );
  if (!output.startsWith('[docker ')) return output;
  const commit = commitReport(output);
  if (commit)
    return [
      commit.tagged ? commit.tag : t('containers.commitUntagged'),
      commit.id,
      commit.archive,
      commit.archive_bytes && formatBytes(commit.archive_bytes),
      commit.archive_sha256 && 'SHA-256  ' + commit.archive_sha256,
      commit.error,
    ]
      .filter(Boolean)
      .join('\n');
  return output.replace(
    /^\[docker (\d+)\] (container\.\w+|image\.(?:pull|save))$/gm,
    (line: string, stamp: string, action: string) => {
      const label = taskAction(action, t);
      return label === action ? line : formatShortTime(Number(stamp)) + '  ' + label;
    },
  );
}
