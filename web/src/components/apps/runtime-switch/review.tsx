import { useCallback, useState } from 'react';
import { useNavigate } from 'react-router';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { runtimeIssue, type Operation } from '@/components/websites/batch/operations';
import type { FastCgiRuntime } from '@/lib/apps/fastcgi';
import type { Website } from '@/components/websites/types';
import { useConfirm } from '@/hooks/use-confirm';
import { useI18n } from '@/hooks/use-i18n';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { api, errorMessage } from '@/lib/api';
import { extensionPath } from '@/lib/apps/instances';
import { parallelInstall } from '@/lib/apps/parallel-install';
import type {
  AppPackage,
  InstalledAppInstance as Instance,
  ExtensionInventory,
} from '@/lib/apps/types';
import { MissingExtensions } from './missing-extensions';
import { SiteSelection } from './site-selection';

type Modules = ExtensionInventory;
type ReviewProps = {
  source: Instance;
  sourceBinding: string;
  runtime?: FastCgiRuntime;
  sites: Website[];
  target?: Instance;
  version: string;
  catalog?: AppPackage;
  busy: boolean;
  setBusy: (value: boolean) => void;
  onInstall: (pkg: AppPackage) => void;
  onTaskStarted: (id: number, title: string) => void;
  onClose: () => void;
};

export function RuntimeReview({
  source,
  sourceBinding,
  runtime,
  sites,
  target,
  version,
  catalog,
  busy,
  setBusy,
  onInstall,
  onTaskStarted,
  onClose,
}: ReviewProps) {
  const { t } = useI18n();
  const confirm = useConfirm();
  const navigate = useNavigate();
  const [modules, setModules] = useState<{
    current: Modules;
    missing: Modules;
    available: Modules;
  }>();
  const [accepted, setAccepted] = useState(false);
  const [ids, setIds] = useState<number[]>([]);
  const [error, setError] = useState('');
  const compare = useCallback(
    async (read: PollFetcher) => {
      const current = (await read<Modules>(extensionPath(source))).filter((item) => item.installed);
      const next = target ? await read<Modules>(extensionPath(target)) : [];
      const loaded = new Set(next.filter((item) => item.installed).map((item) => item.slug));
      if (!current.length || (target && !loaded.size)) throw new Error(t('apps.moduleReportEmpty'));
      const missing = target ? current.filter((item) => !loaded.has(item.slug)) : [];
      const available = next.filter(
        (item) =>
          !item.installed &&
          item.manageable &&
          !item.core &&
          item.package &&
          missing.some((other) => other.slug === item.slug),
      );
      setAccepted(false);
      setModules({ current, missing, available });
    },
    [source, target, t],
  );
  const { loading, loadError } = usePolling(compare, { delayMs: 0, pollMs: 0 });
  if (loading || (!modules && !loadError)) return <Spinner />;
  const draft =
    !target && catalog
      ? parallelInstall(catalog, version, source, loadError ? [] : (modules?.current ?? []))
      : undefined;
  const selected = sites.filter((site) => ids.includes(site.id) && !runtimeIssue(site, runtime));
  const targetBinding = runtime?.binding;
  const warn = !!loadError || !!modules?.missing.length;

  async function submit() {
    if (
      !target ||
      !targetBinding ||
      !modules ||
      loadError ||
      busy ||
      !selected.length ||
      (warn && !accepted)
    )
      return;
    setBusy(true);
    setError('');
    try {
      const ok = await confirm({
        title: t('siteBatch.php'),
        description: t('apps.confirmSwitch', {
          count: selected.length,
          from: source.version,
          to: version,
        }),
        typeToConfirm: version,
        confirmText: t('siteBatch.php'),
        destructive: true,
      });
      if (!ok) return;
      const operation: Operation = {
        action: 'php',
        php: targetBinding,
        binding: {
          source: sourceBinding,
          source_id: source.install_id,
          target_id: target.install_id,
          reviewed_missing: modules.missing.map((item) => item.slug),
        },
      };
      const result = await api.post<{ task_id: number }>('/websites/batches', {
        operation,
        sites: selected.map((site) => ({
          id: site.id,
          revision: site.revision,
          domain: site.primary_domain,
        })),
      });
      onClose();
      void navigate('/websites?batch=' + result.task_id);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {warn && (
        <Alert variant="warning">
          <AlertDescription className="break-words">
            {loadError
              ? t('apps.moduleReportFailed') + ' ' + loadError
              : t('apps.missingModules', {
                  modules: modules?.missing.map((item) => item.name).join(', ') ?? '',
                })}
          </AlertDescription>
        </Alert>
      )}
      {draft && (
        <>
          <p className="text-muted-foreground">{t('apps.parallelInstall')}</p>
          {!!draft.excluded.length && (
            <Alert variant="warning">
              <AlertDescription>
                {t('apps.notPreselected', { items: draft.excluded.join(', ') })}
              </AlertDescription>
            </Alert>
          )}
          <Button disabled={busy} onClick={() => onInstall(draft.prepared)}>
            {t('apps.install')} · {version}
          </Button>
        </>
      )}
      {target && !loadError && (
        <>
          {!!modules?.available.length && target.can_operate && (
            <MissingExtensions
              target={target}
              available={modules.available}
              busy={busy}
              setBusy={setBusy}
              onTaskStarted={onTaskStarted}
            />
          )}
          {!warn && (
            <p role="status">{t('apps.modulesMatch', { count: modules?.current.length ?? 0 })}</p>
          )}
          {sites.length === 0 ? (
            <p>{t('apps.noBoundSites')}</p>
          ) : (
            <>
              {warn && (
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    className="size-4 accent-primary"
                    checked={accepted}
                    onChange={(e) => setAccepted(e.target.checked)}
                    disabled={busy}
                  />
                  {t('apps.reviewModules')}
                </label>
              )}
              <SiteSelection
                sites={sites}
                runtime={runtime}
                ids={ids}
                setIds={setIds}
                busy={busy}
              />
              {error && (
                <p className="text-destructive" role="alert">
                  {error}
                </p>
              )}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  {source.version} → {version} ·{' '}
                  {t('apps.selectionCount', { count: selected.length })}
                </span>
                <Button
                  disabled={busy || !selected.length || (warn && !accepted)}
                  onClick={() => void submit()}
                >
                  {busy && <Spinner />}
                  {t('siteBatch.php')}
                </Button>
              </div>
            </>
          )}
        </>
      )}
    </>
  );
}
