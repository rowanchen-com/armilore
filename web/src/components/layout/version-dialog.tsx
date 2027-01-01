import { ArrowCircleUp, ArrowSquareOut, ArrowsClockwise, CheckCircle } from '@phosphor-icons/react';
import { Link } from 'react-router';

import { CollapsibleSection } from '@/components/common/form-section';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Spinner } from '@/components/ui/spinner';
import { PROJECT_URL } from '@/config/navigation';
import { useAuth } from '@/hooks/use-auth';
import { useI18n } from '@/hooks/use-i18n';
import { formatBytes } from '@/lib/format';
import { UpgradeProgress } from './upgrade-progress';
import { usePanelUpdate } from './use-panel-update';

/** Strip internal HTML comments and CI download boilerplate from release notes for end users. */
function cleanReleaseNotes(raw: string): string {
  const withoutDownloads = raw.split('<!-- armilore-downloads -->')[0] ?? raw;
  return withoutDownloads
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/^\s*Linux amd64 \/ arm64 ·.*$/m, '')
    .trim();
}

export function VersionDialog() {
  const state = usePanelUpdate();
  const { t } = useI18n();
  const {
    open,
    onOpenChange,
    installed,
    tracking,
    connection,
    unread,
    unconfirmed,
    update,
    upgrade,
    startingUpgrade,
  } = state;
  const result =
    upgrade?.state === 'success'
      ? 'set.updateSuccess'
      : upgrade?.state === 'restored'
        ? 'set.updateRestored'
        : 'set.updateFailed';
  const running = tracking || startingUpgrade;
  const available = !unconfirmed && !running && update?.has_update;
  const status =
    unconfirmed || (tracking && connection === 'offline')
      ? 'set.updateUnconfirmed'
      : running
        ? connection === 'reconnecting'
          ? 'set.updateReconnect'
          : 'set.updateRunning'
        : unread
          ? result
          : null;
  const label = [t('set.updateTitle'), status && t(status), available && t('set.updateAvailable')]
    .filter(Boolean)
    .join(' · ');
  return (
    <>
      <button
        type="button"
        onClick={() => onOpenChange(true)}
        className="relative inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-0.5 tabular-nums hover:text-primary"
        aria-haspopup="dialog"
        aria-expanded={open}
        title={label}
      >
        <span aria-live="polite" aria-atomic="true">
          v{installed}
          <span className="sr-only"> {label}</span>
        </span>
        {available && (
          <span
            className="absolute -top-0.5 -right-0.5 size-2 rounded-full bg-destructive ring-2 ring-background"
            aria-hidden="true"
          />
        )}
        {running && connection !== 'offline' && <Spinner aria-hidden="true" />}
      </button>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-w-lg p-5 sm:p-6">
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
  const { isAdmin, session } = useAuth();
  // After an in-place upgrade the session can still describe the previous build.
  const sourceUrl =
    changed && info?.commit && session?.source_url
      ? `${PROJECT_URL}/tree/${info.commit}`
      : session?.source_url || PROJECT_URL;
  const link = 'inline-flex items-center gap-1 text-primary hover:underline';
  const cleanNotes = update?.notes ? cleanReleaseNotes(update.notes) : '';
  const canUpgradeNow = Boolean(
    isAdmin &&
    info?.can_upgrade &&
    update?.has_update &&
    update.target &&
    !hostUnsupported &&
    !tracking,
  );

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t('set.updateTitle')}</DialogTitle>
        <DialogDescription>
          {info
            ? t(
                info.channel === 'local'
                  ? 'set.localHelp'
                  : isAdmin
                    ? 'set.checkHelp'
                    : 'set.stable',
              )
            : tracking
              ? t('set.updateRunning')
              : !failed && t('common.loading')}
        </DialogDescription>
      </DialogHeader>

      <div className="space-y-4 text-sm">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/80 bg-muted/30 p-4">
          <div className="space-y-1">
            <div className="text-xs text-muted-foreground">{t('set.currentVersion')}</div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-2xl font-semibold tracking-tight tabular-nums">
                v{installed}
              </span>
              {update ? (
                <Badge variant={update.has_update ? 'default' : 'success'} dot>
                  {update.has_update
                    ? `${t('set.updateAvailable')} · v${update.latest}`
                    : t('set.upToDate')}
                </Badge>
              ) : (
                info && (
                  <Badge variant="secondary">
                    {t(info.channel === 'stable' ? 'set.stable' : 'set.localBuild')}
                  </Badge>
                )
              )}
            </div>
            {update?.published_at && (
              <p className="text-xs text-muted-foreground tabular-nums">
                {t('set.publishedAt')} {new Date(update.published_at).toLocaleString(locale)}
              </p>
            )}
          </div>

          <div className="flex items-center gap-2">
            {canUpgradeNow && !failed && !lowSpace && connection !== 'offline' ? (
              <Button disabled={upgradeBlocked} onClick={() => void startUpgrade()}>
                {startingUpgrade ? <Spinner /> : <ArrowCircleUp />}
                {t('set.installUpdate')}
              </Button>
            ) : (
              ((isAdmin && info?.channel !== 'local') || (!info && failed)) && (
                <Button
                  variant={update && !update.has_update ? 'outline' : 'default'}
                  disabled={startingUpgrade || (connection !== 'offline' && (checking || tracking))}
                  aria-busy={checking}
                  onClick={retry}
                >
                  {checking ? <Spinner /> : <ArrowsClockwise />}
                  {t(checking ? 'common.loading' : isAdmin ? 'set.checkUpdate' : 'common.refresh')}
                </Button>
              )
            )}
          </div>
        </div>

        {/* Status / Warning Callouts */}
        {failed && (
          <Alert variant="destructive">
            <AlertDescription>{t('set.updateCheckFailed')}</AlertDescription>
          </Alert>
        )}

        {unconfirmed && (
          <Alert variant="warning">
            <AlertDescription>{t('set.updateUnknown')}</AlertDescription>
          </Alert>
        )}

        {connection === 'offline' && (
          <Alert variant="warning">
            <AlertDescription>{t('set.updateTimeout')}</AlertDescription>
          </Alert>
        )}

        {hostUnsupported && (
          <Alert variant="warning">
            <AlertDescription className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span>{t('sysx.hostUnsupported')}</span>
              <Link className={link} to="/system?tab=distro" onClick={() => onOpenChange(false)}>
                {t('sysx.matrixLabel')}
              </Link>
            </AlertDescription>
          </Alert>
        )}

        {upgradeError && (
          <Alert variant="destructive">
            <AlertDescription>{upgradeError}</AlertDescription>
          </Alert>
        )}

        {/* Upgrade Guard Notices (only when update is available and blocked/low space) */}
        {canUpgradeNow && (upgrade?.restart_required || tasksRunning || lowSpace) && (
          <Alert variant={lowSpace ? 'destructive' : 'warning'}>
            <AlertDescription className="space-y-1.5 text-xs">
              {upgrade?.restart_required ? (
                <p>{t('set.updateRestartRequired')}</p>
              ) : tasksRunning ? (
                <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span>{t('set.updateTasksRunning', { count: upgrade?.running_tasks ?? 0 })}</span>
                  <Link className={link} to="/tasks" onClick={() => onOpenChange(false)}>
                    {t('nav.tasks')}
                  </Link>
                </p>
              ) : (
                update?.space && (
                  <div className="space-y-1">
                    <p className="font-medium">{t('set.updateSpaceLow')}</p>
                    <p className="tabular-nums">
                      {t('set.updateSpace', {
                        path: update.space.path,
                        required: formatBytes(update.space.required),
                        available: formatBytes(update.space.available),
                      })}
                    </p>
                  </div>
                )
              )}
            </AlertDescription>
          </Alert>
        )}

        {/* Live Upgrade Progress */}
        {isAdmin && upgrade && (!unconfirmed || upgrade.running) && (
          <UpgradeProgress job={upgrade} connection={connection} />
        )}

        {tracking && !upgrade && connection !== 'offline' && (
          <p className="flex items-center gap-2 text-xs text-muted-foreground" role="status">
            <Spinner className="size-3.5" />
            {t(startingUpgrade ? 'set.updateRunning' : 'set.updateReconnect')}
          </p>
        )}

        {changed && !tracking && (
          <Alert variant="success">
            <CheckCircle className="size-4" />
            <AlertDescription className="flex w-full flex-wrap items-center justify-between gap-2">
              <span>{t('set.updateRefreshHint')}</span>
              <Button variant="outline" size="sm" onClick={() => window.location.reload()}>
                {t('set.updateRefreshPage')}
              </Button>
            </AlertDescription>
          </Alert>
        )}

        {isAdmin && (unconfirmed || upgrade?.id) && (
          <Link
            className={`${link} text-xs`}
            to="/logs?sub=system&file=panel-update.log"
            onClick={() => onOpenChange(false)}
          >
            {t('logs.act.viewLogs')} · panel-update.log
          </Link>
        )}

        {/* Human-Readable Release Notes */}
        {cleanNotes && (
          <div className="space-y-1.5">
            <h3 className="text-xs font-semibold text-muted-foreground">{t('set.releaseNotes')}</h3>
            <div className="max-h-44 overflow-y-auto rounded-lg border border-border/80 bg-muted/20 p-3 text-sm leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere] text-foreground">
              {cleanNotes}
            </div>
          </div>
        )}

        {/* Technical Build Info — tucked cleanly out of sight for normal users */}
        {info && (
          <CollapsibleSection
            title={t('set.environment')}
            summary={`${info.os} / ${info.runtime}`}
            bodyClassName="p-3.5"
          >
            <dl className="grid gap-x-4 gap-y-2.5 text-xs sm:grid-cols-2 [&_dt]:mb-0.5 [&_dt]:text-muted-foreground [&_dd]:font-medium">
              <div>
                <dt>{t('set.environment')}</dt>
                <dd>
                  {info.os} / {info.runtime}
                </dd>
              </div>
              <div>
                <dt>{t('set.builtAt')}</dt>
                <dd className="tabular-nums">
                  {info.built_at ? new Date(info.built_at).toLocaleString(locale) : '—'}
                </dd>
              </div>
              {info.build_id && (
                <div>
                  <dt>{t('set.buildId')}</dt>
                  <dd className="font-mono">
                    <a
                      className={link}
                      href={`${PROJECT_URL}/actions/runs/${info.build_id}`}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      #{info.build_id}
                      <ArrowSquareOut className="size-3" />
                    </a>
                  </dd>
                </div>
              )}
              {info.commit && (
                <div>
                  <dt>{t('set.commit')}</dt>
                  <dd className="font-mono">
                    <a
                      className={link}
                      href={sourceUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {info.commit.slice(0, 12)}
                      <ArrowSquareOut className="size-3" />
                    </a>
                  </dd>
                </div>
              )}
            </dl>
          </CollapsibleSection>
        )}

        {/* Subtle Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/80 pt-3 text-xs text-muted-foreground">
          <a
            href={PROJECT_URL + '/releases'}
            className={link}
            target="_blank"
            rel="noopener noreferrer"
          >
            {t('set.releasePage')}
            <ArrowSquareOut className="size-3.5" />
          </a>
          {checkedAt && (
            <span className="tabular-nums">
              {t('set.checkedAt')} {checkedAt.toLocaleString(locale)}
            </span>
          )}
        </div>
      </div>
    </>
  );
}
