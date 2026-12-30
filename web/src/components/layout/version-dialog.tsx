import {
  ArrowCircleUp,
  ArrowSquareOut,
  ArrowsClockwise,
  DownloadSimple,
} from '@phosphor-icons/react';
import { formatBytes } from '@/lib/format';
import { usePanelUpdate } from './use-panel-update';
import { UpgradeProgress } from './upgrade-progress';
import { Link } from 'react-router';

import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { Badge } from '@/components/ui/badge';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useI18n } from '@/hooks/use-i18n';
import { useAuth } from '@/hooks/use-auth';

export function VersionDialog() {
  const state = usePanelUpdate();
  const { t } = useI18n();
  const { open, onOpenChange, installed, tracking, connection, unread, upgrade, startingUpgrade } =
    state;
  const result =
    upgrade?.state === 'success'
      ? 'set.updateSuccess'
      : upgrade?.state === 'restored'
        ? 'set.updateRestored'
        : 'set.updateFailed';
  const label =
    (tracking && connection === 'offline') || (unread && state.unconfirmed)
      ? 'set.updateUnconfirmed'
      : tracking || startingUpgrade
        ? 'set.updateRunning'
        : unread
          ? result
          : 'set.checkUpdate';
  return (
    <>
      <span className="ml-auto tabular-nums sm:ml-0">v{installed}</span>
      <span aria-hidden className="h-3.5 w-px bg-border" />
      <button
        type="button"
        onClick={() => onOpenChange(true)}
        className="inline-flex cursor-pointer items-center gap-1 hover:text-primary"
        aria-haspopup="dialog"
      >
        <span aria-live="polite">{t(label)}</span>
        {(tracking || startingUpgrade) && connection !== 'offline' ? (
          <Spinner className="size-4" />
        ) : (
          <ArrowCircleUp className="size-4 shrink-0" />
        )}
      </button>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-w-[52rem] p-5 sm:p-7">
          {open && <VersionDetails {...state} />}
        </DialogContent>
      </Dialog>
    </>
  );
}

function VersionDetails({
  onOpenChange,
  info,
  update,
  checkedAt,
  failed,
  upgrade,
  upgradeError,
  unconfirmed,
  connection,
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
}: ReturnType<typeof usePanelUpdate>) {
  const { locale, t } = useI18n();
  const { isAdmin } = useAuth();
  const repo = 'https://github.com/rowanchen-com/armilore';
  const link = 'inline-flex items-center gap-1 text-primary hover:underline';
  return (
    <>
      <DialogHeader>
        <DialogTitle className="text-xl">{t('set.updateTitle')}</DialogTitle>
        <DialogDescription>
          {info
            ? t(info.channel === 'local' ? 'set.localHelp' : 'set.checkHelp')
            : tracking
              ? t('set.updateRunning')
              : !failed && t('common.loading')}
        </DialogDescription>
      </DialogHeader>
      <div className="space-y-5 text-sm">
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border bg-muted/40 p-5">
          <div>
            <div className="mb-1 text-muted-foreground">{t('set.currentVersion')}</div>
            <div className="flex items-center gap-3">
              <span className="text-2xl font-semibold tabular-nums">v{installed}</span>
              {info && (
                <Badge variant="outline">
                  {t(info.channel === 'stable' ? 'set.stable' : 'set.localBuild')}
                </Badge>
              )}
            </div>
          </div>
          {info?.channel !== 'local' && (
            <Button
              disabled={startingUpgrade || (connection !== 'offline' && (checking || tracking))}
              aria-busy={checking}
              onClick={retry}
            >
              {checking ? <Spinner /> : <ArrowsClockwise />}
              {t(checking ? 'common.loading' : failed ? 'set.checkUpdate' : 'common.refresh')}
            </Button>
          )}
        </div>
        {info && (
          <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-2 [&_dt]:mb-1 [&_dt]:text-muted-foreground [&_dd]:font-medium">
            <div>
              <dt>{t('set.environment')}</dt>
              <dd>
                {info.os} / {info.runtime}
              </dd>
            </div>
            <div>
              <dt>{t('set.builtAt')}</dt>
              <dd>{info.built_at ? new Date(info.built_at).toLocaleString(locale) : '—'}</dd>
            </div>
            <div>
              <dt>{t('set.buildId')}</dt>
              <dd>
                {info.build_id ? (
                  <a
                    className={link}
                    href={`${repo}/actions/runs/${info.build_id}`}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    #{info.build_id}
                    <ArrowSquareOut />
                  </a>
                ) : (
                  '—'
                )}
              </dd>
            </div>
            <div>
              <dt>{t('set.commit')}</dt>
              <dd>
                {info.commit ? (
                  <a
                    className={link}
                    href={`${repo}/commit/${info.commit}`}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {info.commit.slice(0, 12)}
                    <ArrowSquareOut />
                  </a>
                ) : (
                  '—'
                )}
              </dd>
            </div>
          </dl>
        )}
        {failed && (
          <p role="alert" className="text-destructive">
            {t('set.updateCheckFailed')}
          </p>
        )}
        {unconfirmed && (
          <div className="rounded-lg border bg-muted/40 p-3" role="alert">
            {t('set.updateUnknown')}
          </div>
        )}
        {isAdmin && upgrade && (!unconfirmed || upgrade.running) && (
          <UpgradeProgress job={upgrade} connection={connection} />
        )}
        {isAdmin && (unconfirmed || upgrade?.id) && (
          <Link
            className={link}
            to="/logs?sub=system&file=panel-update.log"
            onClick={() => onOpenChange(false)}
          >
            {t('logs.act.viewLogs')} · panel-update.log
          </Link>
        )}
        {connection === 'offline' && (
          <div
            className="flex flex-wrap items-center gap-3 rounded-lg border bg-muted/40 p-3"
            role="alert"
          >
            <p className="min-w-0 flex-1 basis-52">{t('set.updateTimeout')}</p>
          </div>
        )}
        {tracking && !upgrade && connection !== 'offline' && (
          <p className="flex items-center gap-2 text-muted-foreground" role="status">
            <Spinner />
            {t(startingUpgrade ? 'set.updateRunning' : 'set.updateReconnect')}
          </p>
        )}
        {changed && !tracking && (
          <div
            className="flex flex-wrap items-center gap-3 rounded-lg border bg-muted/40 p-3"
            role="status"
          >
            <p className="min-w-0 flex-1 basis-52">{t('set.updateRefreshHint')}</p>
            <Button variant="outline" size="sm" onClick={() => window.location.reload()}>
              {t('set.updateRefreshPage')}
            </Button>
          </div>
        )}
        {hostUnsupported && (
          <div
            role="status"
            className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border bg-muted/40 p-3 text-sm"
          >
            {t('sysx.hostUnsupported')}
            <Link className={link} to="/system?tab=distro" onClick={() => onOpenChange(false)}>
              {t('sysx.matrixLabel')}
            </Link>
          </div>
        )}
        {upgradeError && (
          <p role="alert" className="text-destructive">
            {upgradeError}
          </p>
        )}
        {update && (
          <section className="space-y-3 border-t pt-4">
            <div className="flex flex-wrap items-center gap-3" role="status">
              <strong className="text-base">
                {t('set.latestVersion')} v{update.latest}
              </strong>
              {update.build_id && (
                <a
                  className={link}
                  href={repo + '/actions/runs/' + update.build_id}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  #{update.build_id}
                  <ArrowSquareOut />
                </a>
              )}
              {update.commit && (
                <a
                  className={link}
                  href={repo + '/commit/' + update.commit}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {update.commit.slice(0, 12)}
                  <ArrowSquareOut />
                </a>
              )}
              <Badge variant={update.has_update ? 'default' : 'success'}>
                {t(update.has_update ? 'set.updateAvailable' : 'set.upToDate')}
              </Badge>
            </div>
            {update.published_at && (
              <p className="text-muted-foreground">
                {t('set.publishedAt')} {new Date(update.published_at).toLocaleString(locale)}
              </p>
            )}
            {update.notes && (
              <div>
                <h3 className="mb-1 font-semibold">{t('set.releaseNotes')}</h3>
                <p className="max-h-48 overflow-y-auto whitespace-pre-wrap [overflow-wrap:anywhere]">
                  {update.notes}
                </p>
              </div>
            )}
            {update.assets.length > 0 && (
              <>
                <h3 className="font-semibold">{t('set.releaseFiles')}</h3>
                <div className="grid gap-2 sm:grid-cols-2">
                  {update.assets.map((asset) => (
                    <a
                      key={asset.name}
                      title={asset.digest ?? undefined}
                      className="flex items-center justify-between gap-1 rounded-lg border px-3 py-2 hover:bg-accent"
                      href={`${repo}/releases/download/v${update.latest}/${asset.name}`}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      <span className="flex items-center gap-2 break-all">
                        <DownloadSimple className="shrink-0" />
                        {asset.name}
                      </span>
                      <span className="shrink-0 text-muted-foreground">
                        {formatBytes(asset.size)}
                      </span>
                    </a>
                  ))}
                </div>
              </>
            )}
            {isAdmin &&
              info?.can_upgrade &&
              update.has_update &&
              update.target &&
              !hostUnsupported &&
              !tracking && (
                <div className="flex flex-wrap items-center gap-3 rounded-lg border border-primary/30 bg-primary/5 p-3">
                  <Button disabled={upgradeBlocked} onClick={() => void startUpgrade()}>
                    {startingUpgrade ? <Spinner /> : <ArrowsClockwise />}
                    {t('set.installUpdate')}
                  </Button>
                  {upgrade?.restart_required ? (
                    <span role="status">{t('set.updateRestartRequired')}</span>
                  ) : tasksRunning ? (
                    <span role="status" className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      {t('set.updateTasksRunning', { count: upgrade?.running_tasks ?? 0 })}
                      <Link className={link} to="/tasks" onClick={() => onOpenChange(false)}>
                        {t('nav.tasks')}
                      </Link>
                    </span>
                  ) : (
                    update.space && (
                      <div
                        className="min-w-0 flex-1 basis-56 space-y-1 text-sm tabular-nums [overflow-wrap:anywhere]"
                        role="status"
                      >
                        {lowSpace && (
                          <p className="font-medium text-destructive">{t('set.updateSpaceLow')}</p>
                        )}
                        <p>
                          {t('set.updateSpace', {
                            path: update.space.path,
                            required: formatBytes(update.space.required),
                            available: formatBytes(update.space.available),
                          })}
                        </p>
                      </div>
                    )
                  )}
                  {lowSpace && !tasksRunning && !upgrade?.restart_required && (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={checking || startingUpgrade}
                      onClick={retry}
                    >
                      <ArrowsClockwise className="size-4" />
                      {t('common.refresh')}
                    </Button>
                  )}
                </div>
              )}
          </section>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-4">
          <a href={repo + '/releases'} className={link} target="_blank" rel="noopener noreferrer">
            {t('set.releasePage')}
            <ArrowSquareOut />
          </a>
          {checkedAt && (
            <span className="text-muted-foreground">
              {t('set.checkedAt')} {checkedAt.toLocaleString(locale)}
            </span>
          )}
        </div>
      </div>
    </>
  );
}
