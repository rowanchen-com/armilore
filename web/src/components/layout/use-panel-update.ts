import { useCallback, useEffect, useEffectEvent, useState } from 'react';

import { useAuth } from '@/hooks/use-auth';
import { useConfirm } from '@/hooks/use-confirm';
import { useI18n } from '@/hooks/use-i18n';
import { apiRequest, ApiRequestError, errorMessage } from '@/lib/api';
import type { UpgradeStatus, UpgradeTarget } from './upgrade-progress';

/** Payload of `GET /version`. */
interface VersionInfo {
  version: string;
  channel: 'stable' | 'local';
  can_upgrade: boolean;
  build_id: string | null;
  commit: string | null;
  built_at: string | null;
  runtime: string;
  os: string;
}

interface UpdateInfo {
  latest: string;
  build_id: string | null;
  has_update: boolean;
  published_at: string | null;
  commit: string | null;
  notes: string;
  assets: { name: string; size: number; digest: string | null }[];
  target: UpgradeTarget | null;
  space?: { path: string; required: number; available: number; sufficient: boolean };
}

const statusPath = '/version/upgrade';
const reconnectWindow = 120_000;

// Until the POST replies, exclude the previous job even if it updated the same build.
type Watch = { id: string } | { previous?: string; build: string; sentAt: number };

function savedWatch(key: string): Watch | null {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (typeof value?.id === 'string') return { id: value.id };
    if (typeof value?.build === 'string' && Number.isFinite(value.sentAt)) return value;
  } catch {
    // The browser may block site storage.
  }
  return null;
}

function storeWatch(key: string, next: Watch | null) {
  try {
    if (next) localStorage.setItem(key, JSON.stringify(next));
    else localStorage.removeItem(key);
  } catch {
    // Keep tracking this request in memory even without persistent storage.
  }
}

function read<T>(path: string, signal: AbortSignal) {
  return apiRequest<T>(path, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
    silent: true,
    cache: 'no-store',
  });
}

export function usePanelUpdate() {
  const { t } = useI18n();
  const { isAdmin, session } = useAuth();
  const confirm = useConfirm();
  const [open, setOpen] = useState(false);
  const [info, setInfo] = useState<VersionInfo | null>(null);
  const [update, setUpdate] = useState<UpdateInfo | null>(null);
  const [checkedAt, setCheckedAt] = useState<Date>();
  const [failed, setFailed] = useState(false);
  const [upgrade, setUpgrade] = useState<UpgradeStatus | null>(null);
  const [upgradeError, setUpgradeError] = useState('');
  const [connection, setConnection] = useState<'online' | 'reconnecting' | 'offline'>('online');
  const [startingUpgrade, setStartingUpgrade] = useState(false);
  const [revision, refresh] = useState(0);
  // Only remember the outstanding check. All status and version data come from the panel.
  const resumeKey = 'armilore.panel-update.' + session?.user.id;
  const [watch, setWatch] = useState<Watch | null>(() => (isAdmin ? savedWatch(resumeKey) : null));
  const remember = useCallback(
    (next: Watch | null) => {
      setWatch(next);
      storeWatch(resumeKey, next);
    },
    [resumeKey],
  );
  const [unread, setUnread] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const tracking = isAdmin && !!watch;
  const paused = connection === 'offline';
  const tasksRunning = (upgrade?.running_tasks ?? 0) > 0;
  const hostUnsupported = upgrade?.host_supported === false;
  const lowSpace = update?.space?.sufficient === false;
  const upgradeBlocked =
    startingUpgrade ||
    tracking ||
    tasksRunning ||
    hostUnsupported ||
    lowSpace ||
    upgrade?.restart_required ||
    connection !== 'online';
  const watchTasks =
    open && !!update?.target && tasksRunning && !upgrade?.restart_required && !hostUnsupported;

  // Keep the footer indicator useful before the dialog is opened. This is a
  // single quiet check and never starts an upgrade or shows a global error.
  useEffect(() => {
    if (!isAdmin || !session || tracking || startingUpgrade) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function preload() {
      try {
        const current = await read<VersionInfo>('/version', signal);
        if (signal.aborted) return;
        setInfo(current);
        if (current.channel !== 'stable') return;
        const latest = await read<UpdateInfo>('/version/check', signal);
        if (signal.aborted) return;
        setUpdate(latest);
        setCheckedAt(new Date());
      } catch {
        // The dialog remains the place for an explicit retry and error detail.
      }
    }
    void preload();
    return () => controller.abort();
  }, [isAdmin, session, tracking, startingUpgrade]);

  // Checking a public release is a deliberate action. A closed window follows
  // the local job only and never contacts the remote release service.
  useEffect(() => {
    if (!open || tracking || startingUpgrade) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function check() {
      const current = await read<VersionInfo>('/version', signal);
      if (signal.aborted) return;
      setInfo(current);
      if (current.channel !== 'stable') return;
      if (isAdmin && current.can_upgrade) {
        const job = await read<UpgradeStatus>(statusPath, signal);
        if (signal.aborted) return;
        setUpgrade(job);
        if (job.running && job.id) {
          remember({ id: job.id });
          return;
        }
      }
      const latest = await read<UpdateInfo>('/version/check', signal);
      if (signal.aborted) return;
      setUpdate(latest);
      setCheckedAt(new Date());
    }
    void check().catch(() => {
      if (!signal.aborted) setFailed(true);
    });
    return () => controller.abort();
  }, [open, tracking, startingUpgrade, revision, isAdmin, remember]);

  const finishTracking = useEffectEvent(() => {
    setWatch(null);
    setUnread(!open);
    if (open) storeWatch(resumeKey, null);
    setInfo(null);
    setUpdate(null);
    setCheckedAt(undefined);
  });

  useEffect(() => {
    if (!isAdmin || startingUpgrade || paused || (!tracking && !watchTasks)) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number;
    let disconnectedAt = 0;
    async function poll() {
      try {
        const job = await read<UpgradeStatus>(statusPath, signal);
        if (signal.aborted) return;
        disconnectedAt = 0;
        setConnection('online');
        if (
          watch &&
          !('id' in watch) &&
          job.id === watch.previous &&
          Date.now() - watch.sentAt < 30_000
        ) {
          // The HTTP connection can close while systemd-run is still queueing the unit.
          timer = window.setTimeout(poll, 2000);
          return;
        }
        const matches =
          !watch ||
          ('id' in watch
            ? job.id === watch.id
            : !!job.id && job.id !== watch.previous && job.target?.build_id === watch.build);
        setUnconfirmed(!matches);
        setUpgrade(job);
        if (job.running && job.id) {
          if (matches && (!watch || !('id' in watch))) remember({ id: job.id });
        } else if (tracking) {
          finishTracking();
          return;
        } else if (!job.running_tasks) {
          setUpdate(null);
          setCheckedAt(undefined);
          refresh((n) => n + 1);
          return;
        }
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof ApiRequestError && (error.status === 401 || error.status === 403)) {
          setUpgrade(null);
          setWatch(null);
          setUpdate(null);
          setUpgradeError(errorMessage(error));
          setFailed(true);
          setConnection('online');
          return;
        }
        if (!disconnectedAt) disconnectedAt = Date.now();
        if (Date.now() - disconnectedAt >= reconnectWindow) {
          setConnection('offline');
          return;
        }
        setConnection('reconnecting');
      }
      timer = window.setTimeout(poll, disconnectedAt || !tracking ? 5000 : 2000);
    }
    timer = window.setTimeout(poll, tracking ? 0 : 5000);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [isAdmin, paused, tracking, watch, remember, startingUpgrade, watchTasks, revision]);

  function retry() {
    setFailed(false);
    setConnection('online');
    setUpgradeError('');
    setUpdate(null);
    setCheckedAt(undefined);
    refresh((n) => n + 1);
  }

  function onOpenChange(next: boolean) {
    setOpen(next);
    if (next) {
      if (unread) {
        storeWatch(resumeKey, null);
        setUnread(false);
      }
      if (paused) retry();
    }
  }

  async function startUpgrade() {
    if (!isAdmin || !info?.can_upgrade || !update?.target || upgradeBlocked) return;
    const accepted = await confirm({
      title: `${t('set.installUpdateTitle')} v${update.latest} #${update.target.build_id}`,
      description: t('set.installUpdateDesc'),
      confirmText: t('set.installUpdate'),
    });
    if (!accepted) return;
    setStartingUpgrade(true);
    setUpgradeError('');
    setUnconfirmed(false);
    remember({ previous: upgrade?.id, build: update.target.build_id, sentAt: Date.now() });
    setUpgrade(null);
    setUpdate(null);
    setCheckedAt(undefined);
    try {
      const status = await apiRequest<{ id: string }>(statusPath, {
        method: 'POST',
        body: JSON.stringify(update.target),
        signal: AbortSignal.timeout(30_000),
      });
      if (!status.id) throw new Error(t('set.updateCheckFailed'));
      remember({ id: status.id });
      setUpgrade({ id: status.id, state: 'pending', running: true, target: update.target });
    } catch (error) {
      // A missing reply can mean the restart has already begun. Query the job
      // again without ever submitting a second upgrade automatically.
      if (
        error instanceof ApiRequestError &&
        error.status >= 400 &&
        error.status < 500 &&
        error.status !== 408
      ) {
        setUpgradeError(errorMessage(error));
        remember(null);
      } else {
        setConnection('reconnecting');
      }
    } finally {
      setStartingUpgrade(false);
    }
  }

  const checking = !failed && !update && !tracking && info?.channel !== 'local';
  const installed =
    info?.version ??
    (upgrade?.state === 'success' && !unconfirmed ? upgrade.target?.latest : null) ??
    session?.version;
  const changed =
    !!info && !!session && (info.version !== session.version || info.build_id !== session.build_id);
  return {
    open,
    onOpenChange,
    info,
    update,
    checkedAt,
    failed,
    upgrade,
    upgradeError,
    connection,
    unread,
    unconfirmed,
    tracking,
    startingUpgrade,
    tasksRunning,
    hostUnsupported,
    lowSpace,
    upgradeBlocked,
    checking,
    retry,
    startUpgrade,
    installed,
    changed,
  };
}
