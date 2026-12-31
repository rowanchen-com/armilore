import { useId } from 'react';
import { ArrowsClockwise as RefreshCw } from '@phosphor-icons/react';
import { Link } from 'react-router';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { instanceLink } from '@/lib/apps/instances';
import { runtimeLabel } from '@/lib/apps/fastcgi';
import { useI18n } from '@/hooks/use-i18n';
import type { useSiteEnvironment } from './use-site-environment';
import type { Website } from './types';

type Environment = ReturnType<typeof useSiteEnvironment>;

export function SiteEngineField({ environment }: { environment: Environment }) {
  const { t } = useI18n();
  const { engines, error, refresh, selectedEngine, engineOptions, engineName } = environment;
  const missingEngine = !!engines && !environment.engineReady();
  const reason = environment.missingFastCgi
    ? 'web.fastCgiParamsMissing'
    : selectedEngine?.status === 'stopped'
      ? 'web.engineStopped'
      : selectedEngine?.status === 'incomplete'
        ? 'web.engineIncomplete'
        : selectedEngine?.status === 'unknown'
          ? 'web.engineUnknown'
          : 'web.noEngine';
  return (
    <div className="space-y-1.5">
      <div className="text-sm font-medium text-subtle-foreground">{t('web.engine')}</div>
      <div className="flex min-h-control flex-wrap items-center gap-2 text-sm">
        {engineOptions.length > 1 || (engineOptions.length && !selectedEngine) ? (
          <NativeSelect
            aria-label={t('web.engine')}
            value={selectedEngine?.install_id ?? ''}
            onChange={(e) => environment.selectEngine(Number(e.target.value))}
          >
            {!selectedEngine && (
              <NativeSelectOption value="" disabled>
                {t('web.engine')}
              </NativeSelectOption>
            )}
            {engineOptions.map((option) => (
              <NativeSelectOption key={option.install_id} value={String(option.install_id)}>
                {option.name} {option.version}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        ) : (
          <>
            {engineName && (
              <span>
                {t('web.managedEngine', {
                  name: engineName,
                })}
              </span>
            )}
            {selectedEngine?.version && (
              <span className="font-mono text-xs">{selectedEngine.version}</span>
            )}
          </>
        )}
        {!engines && !error && (
          <span className="text-xs text-muted-foreground">{t('common.loading')}</span>
        )}
        {selectedEngine?.status === 'running' && (
          <span className="inline-flex items-center gap-1.5 text-xs">
            <span className="size-1.5 rounded-full bg-emerald-500" aria-hidden />
            {t('common.running')}
          </span>
        )}
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t('common.refresh')}
          title={t('common.refresh')}
          onClick={refresh}
        >
          <RefreshCw />
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-xs text-destructive wrap-anywhere">
          {error}
        </p>
      )}
      {missingEngine && !error && (
        <div role="alert" className="text-xs text-destructive">
          {t(reason)}
          <Button size="sm" variant="link" asChild>
            <Link
              to={
                selectedEngine
                  ? instanceLink(selectedEngine.package, selectedEngine.install_id)
                  : '/apps'
              }
              target="_blank"
              rel="noopener noreferrer"
            >
              {t(selectedEngine ? 'apps.serviceControl' : 'containers.openApp')}
            </Link>
          </Button>
        </div>
      )}
    </div>
  );
}
export function SiteRuntimeField({
  environment,
  editing,
  multiple = false,
}: {
  environment: Environment;
  editing?: Website;
  multiple?: boolean;
}) {
  const { t } = useI18n();
  const fieldId = useId();
  const { php, setPhp, pool, setPool, poolOptions, runtimeOptions, selectedRuntime, refresh } =
    environment;
  const original = php === editing?.spec?.php ? editing : undefined;
  const target =
    selectedRuntime ?? (!php && runtimeOptions.length === 1 ? runtimeOptions[0] : undefined);
  const installed = runtimeOptions.length > 0 || !!original?.php_install_id;
  const link = target
    ? instanceLink(target.package, target.install_id)
    : original?.php_install_id && original.php_package
      ? instanceLink(original.php_package, original.php_install_id)
      : installed
        ? '/apps?tab=installed&q=runtime.fastcgi'
        : '/apps?q=runtime.fastcgi';
  const loading = !environment.engines && !environment.error;
  const usable = (item: (typeof runtimeOptions)[number]) =>
    item.ready ||
    item.pools.some((p) => p.ready && (p.owner_id === null || p.owner_id === editing?.id));
  const unavailable = !loading && !environment.error && !runtimeOptions.some(usable);
  return (
    <div className="min-w-0 space-y-2">
      <div className="space-y-1.5">
        <Label htmlFor={`${fieldId}-php`} className="text-sm font-medium text-subtle-foreground">
          {t('web.runtime')}
        </Label>
        <NativeSelect
          id={`${fieldId}-php`}
          aria-describedby={unavailable ? `${fieldId}-hint` : undefined}
          disabled={loading || (!runtimeOptions.length && !php)}
          value={php}
          onChange={(e) => {
            setPhp(e.target.value);
            setPool('');
          }}
        >
          <NativeSelectOption value="">{loading ? t('common.loading') : '—'}</NativeSelectOption>
          {php && !selectedRuntime && (
            <NativeSelectOption value={php} disabled>
              {runtimeLabel(php, original?.php_label)} · {t('siteLink.phpUnavailable')}
            </NativeSelectOption>
          )}
          {runtimeOptions.map((item) => (
            <NativeSelectOption key={item.binding} value={item.binding} disabled={!usable(item)}>
              {item.name} {item.version}
              {!usable(item) && ' · ' + t('web.runtimeOffline')}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        {multiple && <p className="text-xs text-muted-foreground">{t('siteBatch.poolPolicy')}</p>}
        {!multiple && selectedRuntime && (poolOptions.length > 0 || pool) && (
          <div className="space-y-1.5">
            <Label
              htmlFor={`${fieldId}-pool`}
              className="text-sm font-medium text-subtle-foreground"
            >
              {t('web.phpPool')}
            </Label>
            <NativeSelect
              id={`${fieldId}-pool`}
              value={pool}
              onChange={(e) => setPool(e.target.value)}
            >
              <NativeSelectOption value="" disabled={!selectedRuntime.ready}>
                {t('web.phpPoolDefault')}
                {!selectedRuntime.ready && ' · ' + t('web.runtimeOffline')}
              </NativeSelectOption>
              {pool && !poolOptions.some((item) => item.name === pool) && (
                <NativeSelectOption value={pool} disabled>
                  {pool} · {t('siteLink.phpUnavailable')}
                </NativeSelectOption>
              )}
              {poolOptions.map((item) => {
                const taken = item.owner_id !== null && item.owner_id !== editing?.id;
                return (
                  <NativeSelectOption
                    key={item.name}
                    value={item.name}
                    disabled={taken || !item.ready}
                  >
                    {item.name}
                    {taken
                      ? ' · ' + t('web.poolTaken')
                      : !item.ready
                        ? ' · ' + t('web.runtimeOffline')
                        : ''}
                  </NativeSelectOption>
                );
              })}
            </NativeSelect>
          </div>
        )}
        {unavailable && (
          <p
            role="status"
            id={fieldId + '-hint'}
            className="text-xs wrap-anywhere text-muted-foreground"
          >
            {t(installed ? 'web.startRuntime' : 'web.noRuntime')}
          </p>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" onClick={refresh}>
          <RefreshCw weight="regular" />
          {t('common.refresh')}
        </Button>
        <Button variant="link" size="sm" asChild>
          <Link to={link} target="_blank" rel="noopener noreferrer">
            {target
              ? t('containers.openApp') + ' · ' + target.name + ' ' + target.version
              : installed
                ? t('web.manageRuntimes')
                : t('containers.openApp') + ' · PHP'}
          </Link>
        </Button>
      </div>
    </div>
  );
}

export function SiteDirectoryField({
  environment,
  domain,
}: {
  environment: Environment;
  domain: string;
}) {
  const { t } = useI18n();
  const id = useId();
  const { directory, setDirectory, prefix, validDirectory } = environment;
  return (
    <div className="min-w-0 space-y-1.5">
      <Label htmlFor={id} className="text-sm font-medium text-subtle-foreground">
        {t('siteLink.root')}
      </Label>
      <div className="flex min-w-0 items-stretch">
        {prefix && (
          <span
            className="flex max-w-[50%] items-center rounded-l-md border border-r-0 bg-muted px-2 font-mono text-xs text-muted-foreground"
            title={prefix}
          >
            <span className="truncate">{prefix}</span>
          </span>
        )}
        <Input
          id={id}
          value={directory}
          maxLength={255}
          placeholder={domain.trim().toLowerCase().replace(/\.+$/, '') || 'example.com'}
          aria-invalid={!validDirectory}
          className={prefix ? 'min-w-0 rounded-l-none font-mono' : 'font-mono'}
          onChange={(e) => setDirectory(e.target.value)}
        />
      </div>
      {!validDirectory && (
        <p role="alert" className="text-xs text-destructive">
          {t('siteLink.rootRule')}
        </p>
      )}
    </div>
  );
}
