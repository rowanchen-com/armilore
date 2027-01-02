import { useState } from 'react';
import { ArrowsClockwise, ArrowSquareOut } from '@phosphor-icons/react';
import { useI18n } from '@/hooks/use-i18n';
import { api, ApiRequestError, errorMessage } from '@/lib/api';
import { NativeInput } from '@/components/ui/native-input';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { runtimePatches, seriesRuntime } from '@/lib/apps/instances';
import type { InstalledAppInstance } from '@/lib/apps/types';
import { Spinner } from '@/components/ui/spinner';
import { TaskLogDialog } from '@/components/tasks/task-log-dialog';
import { AppDialog } from './app-dialog';
import { useDeploymentReview } from '@/hooks/use-deployment-review';

interface RebuildPlan {
  revision: string;
  container: string;
  image_id: string | null;
  tag: string;
  state: string;
  external: boolean;
  pinned: boolean;
}

interface RebuildProps {
  instance: InstalledAppInstance;
  suggestedRelease?: string;
  onClose: () => void;
  onUpdated: () => Promise<void>;
  onSettings?: () => void;
}

export function DeploymentRebuild({
  instance,
  suggestedRelease,
  onClose,
  onUpdated,
  onSettings,
}: RebuildProps) {
  const installId = instance.install_id;
  const { t } = useI18n();
  const [task, setTask] = useState<number | null>(null);
  const {
    review: plan,
    loading,
    error,
    refresh,
  } = useDeploymentReview<RebuildPlan>(installId, 'rebuild');
  const [pull, setPull] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [failed, setFailed] = useState('');
  const title = t('apps.rebuild') + (plan ? ' · ' + plan.container : '');
  const missing = plan?.state === 'absent';
  const [target, setTarget] = useState(suggestedRelease ?? '');
  const runtime = seriesRuntime(instance);
  const patches = !missing && plan?.tag === instance.version ? runtimePatches(instance) : [];
  const patch = patches.includes(target) ? target : '';
  const stopped = plan?.state === 'created' || plan?.state === 'exited';
  const outdated = !!plan && !!target && !patch;
  const blocked =
    !plan || plan.external || outdated || !(missing || stopped || plan.state === 'running');
  function reload() {
    setFailed('');
    setPull(false);
    setTarget('');
    refresh();
  }

  async function submit() {
    if (blocked || submitting || !plan) return;
    setSubmitting(true);
    setFailed('');
    try {
      const result = await api.post<{ id: number }>('/apps/installed/' + installId + '/operate', {
        action: 'rebuild',
        rebuild_revision: plan.revision,
        pull_image: !!patch || (pull && !plan.pinned),
        ...(patch && { version: patch, expected_version: plan.tag, backup: true }),
      });
      setTask(result.id);
      void onUpdated();
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 409) reload();
      setFailed(errorMessage(err));
    } finally {
      setSubmitting(false);
    }
  }

  if (task !== null)
    return (
      <TaskLogDialog
        taskId={task}
        title={title}
        onCompleted={() => void onUpdated()}
        onClose={() => {
          onClose();
          void onUpdated();
        }}
      />
    );

  return (
    <AppDialog
      title={<span className="[overflow-wrap:anywhere]">{title}</span>}
      busy={submitting}
      onClose={onClose}
      actions={
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={loading || submitting}
          onClick={reload}
        >
          <ArrowsClockwise className="size-4" />
          {t('common.refresh')}
        </Button>
      }
    >
      <div className="min-h-0 space-y-4 overflow-y-auto px-5 py-4 sm:px-6">
        {loading && (
          <p role="status" className="flex items-center gap-2">
            <Spinner />
            {t('common.loading')}
          </p>
        )}
        {plan && (
          <>
            <dl className="grid min-w-0 grid-cols-[minmax(6rem,auto)_minmax(0,1fr)] gap-x-4 gap-y-2 [overflow-wrap:anywhere]">
              <dt className="text-muted-foreground">{t('apps.containerName')}</dt>
              <dd className="font-mono">{plan.container}</dd>
              <dt className="text-muted-foreground">{t('apps.rebuildImage')}</dt>
              <dd className="font-mono">
                {plan.tag}
                {plan.image_id && (
                  <span className="ml-2 text-muted-foreground" title={plan.image_id}>
                    {plan.image_id.slice(7, 19)}
                  </span>
                )}
              </dd>
            </dl>
            {plan.external ? (
              <Alert variant="warning">
                <AlertDescription>{t('apps.rebuildExternal')}</AlertDescription>
              </Alert>
            ) : outdated ? (
              <Alert variant="warning">
                <AlertDescription>{t('apps.updateChanged')}</AlertDescription>
              </Alert>
            ) : blocked ? (
              <Alert variant="warning">
                <AlertDescription>
                  {t('apps.rebuildUnavailable', { state: plan.state })}
                </AlertDescription>
              </Alert>
            ) : (
              <>
                <Alert variant="warning">
                  <AlertDescription>
                    {t(
                      missing
                        ? 'apps.rebuildMissing'
                        : stopped
                          ? 'apps.rebuildStopped'
                          : 'apps.rebuildRunning',
                    )}
                  </AlertDescription>
                </Alert>
                {runtime && (
                  <p className="text-sm text-muted-foreground">{t('apps.seriesRebuild')}</p>
                )}
                {patches.length > 0 && (
                  <label className="grid gap-1.5 text-sm">
                    {t('apps.version')}
                    <NativeSelect
                      value={patch}
                      disabled={submitting}
                      onChange={(event) => setTarget(event.target.value)}
                    >
                      <NativeSelectOption value="">{plan.tag}</NativeSelectOption>
                      {patches.map((v) => (
                        <NativeSelectOption key={v} value={v}>
                          {v}
                        </NativeSelectOption>
                      ))}
                    </NativeSelect>
                  </label>
                )}
                {patch ? (
                  <p role="status" className="text-sm">
                    {t('apps.rebuildRelease', { version: patch })}
                  </p>
                ) : plan.pinned ? (
                  <p className="text-sm text-muted-foreground">
                    {t(runtime ? 'apps.runtimePinned' : 'apps.rebuildPinned')}
                  </p>
                ) : (
                  <div className="space-y-1">
                    <label className="inline-flex items-center gap-2 font-medium">
                      <NativeInput
                        type="checkbox"
                        className="size-4 accent-primary"
                        disabled={submitting}
                        checked={pull}
                        onChange={(event) => setPull(event.target.checked)}
                      />
                      {t('apps.pullImage')}
                    </label>
                    <p className="pl-6 text-muted-foreground" aria-live="polite">
                      {t(
                        pull
                          ? 'apps.rebuildPull'
                          : missing
                            ? 'apps.rebuildLocalTag'
                            : 'apps.rebuildLocal',
                      )}
                    </p>
                  </div>
                )}
              </>
            )}
          </>
        )}
        {(error || failed) && (
          <Alert variant="destructive">
            <AlertDescription>{error || failed}</AlertDescription>
          </Alert>
        )}
      </div>
      <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t px-5 py-3">
        <Button type="button" variant="outline" disabled={submitting} onClick={onClose}>
          {t('common.cancel')}
        </Button>
        {plan?.external && onSettings ? (
          <Button onClick={onSettings}>
            <ArrowSquareOut className="size-4" />
            {t('apps.settings')}
          </Button>
        ) : (
          <Button disabled={blocked || submitting} onClick={() => void submit()}>
            {submitting && <Spinner />}
            {t('apps.rebuild')}
          </Button>
        )}
      </footer>
    </AppDialog>
  );
}
