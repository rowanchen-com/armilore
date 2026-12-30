import { ArrowsClockwise } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Spinner } from '@/components/ui/spinner';
import { useI18n } from '@/hooks/use-i18n';
import { backupMountLabel, type BackupMount } from '@/lib/apps/instances';
import { formatBytes } from '@/lib/format';
import type { useDeploymentReview } from '@/components/apps/use-deployment-review';

export interface ProjectStoragePlan {
  revision: string;
  project_revision: string;
  directory: string;
  binds: string[];
  extras: BackupMount[];
  bytes: number;
  space: { required: number; available: number; sufficient: boolean };
}
export interface ProjectBackupPlan extends ProjectStoragePlan {
  container: string;
  running: boolean;
  tag: string;
  image_id: string;
}

type Preview = ReturnType<typeof useDeploymentReview<ProjectBackupPlan>>;

export function ProjectPreview({
  preview,
  disabled,
  upgrade = false,
  scheduled = false,
}: {
  preview: Preview;
  disabled: boolean;
  upgrade?: boolean;
  scheduled?: boolean;
}) {
  const { t } = useI18n();
  const { review, loading, error, refresh } = preview;
  return (
    <div
      className="space-y-2 rounded-lg border bg-muted/30 p-3 text-sm [overflow-wrap:anywhere]"
      aria-live="polite"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        {review ? (
          <span className="font-medium tabular-nums">
            {review.container} · {formatBytes(review.bytes)}
          </span>
        ) : loading ? (
          <span className="flex items-center gap-2">
            <Spinner />
            {t('apps.checkDirectory')}
          </span>
        ) : (
          <span>{t('bk.scopeApp')}</span>
        )}
        <Button
          type="button"
          variant="ghost"
          size="xs"
          disabled={loading || disabled}
          onClick={refresh}
        >
          <ArrowsClockwise className="size-3.5" />
          {t('common.refresh')}
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      {review && (
        <>
          <div className="flex flex-wrap items-center gap-x-2 text-muted-foreground">
            <span>{t('apps.rebuildImage')}</span>
            <span className="font-mono text-foreground" title={review.image_id}>
              {review.tag} · {review.image_id.slice(7, 19)}
            </span>
          </div>
          <ProjectStorage review={review} />
          <p>
            {t(
              upgrade
                ? review.running
                  ? 'apps.archiveRunning'
                  : 'apps.archiveStopped'
                : scheduled
                  ? 'bk.projectSchedule'
                  : review.running
                    ? 'bk.projectDowntime'
                    : 'bk.remainStopped',
            )}
          </p>
          <p className="text-muted-foreground">
            {t(upgrade ? 'apps.archiveScope' : 'bk.projectScope')}
          </p>
        </>
      )}
    </div>
  );
}

export function ProjectOption({
  checked,
  onChange,
  preview,
  scheduled = false,
  disabled = false,
}: {
  checked: boolean;
  onChange: (enabled: boolean) => void;
  preview: Preview;
  scheduled?: boolean;
  disabled?: boolean;
}) {
  const { t } = useI18n();
  return (
    <div className="min-w-0 basis-full space-y-2">
      <label className="inline-flex cursor-pointer items-center gap-2 text-sm font-medium">
        <Switch checked={checked} disabled={disabled} onCheckedChange={onChange} />
        {t('apps.backupProject')}
      </label>
      {checked && <ProjectPreview preview={preview} disabled={disabled} scheduled={scheduled} />}
    </div>
  );
}

export function ProjectStorage({ review }: { review: ProjectStoragePlan }) {
  const { t } = useI18n();
  return (
    <>
      {' '}
      <div
        className={
          review.space.sufficient
            ? 'text-muted-foreground tabular-nums'
            : 'font-medium text-destructive tabular-nums'
        }
      >
        {!review.space.sufficient && <p role="alert">{t('bk.notEnoughSpace')}</p>}
        {t('bk.archiveCapacity', {
          required: formatBytes(review.space.required),
          available: formatBytes(review.space.available),
        })}
      </div>
      <div className="font-mono">{review.directory}</div>
      {review.binds.length > 0 && (
        <ul className="space-y-1 border-l pl-3 font-mono text-muted-foreground">
          {review.binds.map((path) => (
            <li key={path}>{path}</li>
          ))}
        </ul>
      )}
      {review.extras.length > 0 && (
        <div className="space-y-1 border-t pt-2">
          <ul className="max-h-32 space-y-1 overflow-auto font-mono">
            {review.extras.map((mount) => (
              <li key={mount.source}>{backupMountLabel(t, mount)}</li>
            ))}
          </ul>
          <p className="text-muted-foreground">{t('apps.archiveSpace')}</p>
        </div>
      )}
    </>
  );
}
