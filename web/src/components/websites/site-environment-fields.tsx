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
  const {
    engines,
    engineError,
    engineLoading,
    refresh,
    selectedEngine,
    engineOptions,
    engineName,
  } = environment;
  const missingEngine =
    !!engines &&
    !engineError &&
    !engineLoading &&
    (selectedEngine?.status !== 'running' || environment.missingFastCgi);
  const selectable = engineOptions.length > 1 || (engineOptions.length === 1 && !selectedEngine);
  const target = selectedEngine
    ? instanceLink(selectedEngine.package, selectedEngine.install_id)
    : '/apps';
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
    <div className="min-w-0 space-y-1.5 rounded-lg border border-border/80 bg-muted/30 px-3.5 py-2 text-sm">
      <div className="flex min-h-8 flex-wrap items-center gap-x-3 gap-y-1.5">
        <span className="font-medium text-foreground">{t('web.engine')}</span>
        {selectable ? (
          <NativeSelect
            aria-label={t('web.engine')}
            wrapperClassName="min-w-28 flex-1"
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
        ) : engineName ? (
          <span className="min-w-0 wrap-anywhere">
            {engineName} {selectedEngine?.version}
          </span>
        ) : !engines && !engineError ? (
          <span className="text-muted-foreground">{t('common.loading')}</span>
        ) : null}
        {selectedEngine?.status === 'running' && !engineError && !environment.missingFastCgi && (
          <span className="inline-flex items-center gap-1.5 text-muted-foreground">
            <span className="size-1.5 rounded-full bg-emerald-500" aria-hidden />
            {t('common.running')}
          </span>
        )}
        {missingEngine && !selectedEngine && (
          <span role="status" className="min-w-32 flex-1 text-muted-foreground">
            {t(reason)}
          </span>
        )}
        {missingEngine && (
          <Button
            size="sm"
            variant="link"
            className="h-auto max-w-full px-0 whitespace-normal"
            asChild
          >
            <Link to={target} target="_blank" rel="noopener noreferrer">
              {t(selectedEngine ? 'apps.serviceControl' : 'containers.openApp')}
            </Link>
          </Button>
        )}
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="ml-auto"
          aria-label={t('common.refresh')}
          title={t('common.refresh')}
          disabled={engineLoading}
          onClick={refresh}
        >
          <RefreshCw className={engineLoading ? 'motion-safe:animate-spin' : undefined} />
        </Button>
      </div>
      {(engineError || (missingEngine && selectedEngine)) && (
        <p role="alert" className="text-sm text-destructive wrap-anywhere">
          {engineError || t(reason)}
        </p>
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
  const loading = environment.runtimeLoading;
  const usable = (item: (typeof runtimeOptions)[number]) =>
    item.ready ||
    item.pools.some((p) => p.ready && (p.owner_id === null || p.owner_id === editing?.id));
  const unavailable = !loading && !environment.runtimeError && !runtimeOptions.some(usable);
  const showPool = !multiple && selectedRuntime && (poolOptions.length > 0 || pool);
  return (
    <div className="min-w-0 space-y-2">
      <div className={showPool ? 'grid min-w-0 items-start gap-4 sm:grid-cols-2' : 'space-y-1.5'}>
        <div className="min-w-0 space-y-1.5">
          <Label htmlFor={`${fieldId}-php`}>{t('web.runtime')}</Label>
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
              <NativeSelectOption
                key={item.binding}
                value={item.binding}
                disabled={multiple ? !item.ready : !usable(item)}
              >
                {item.name} {item.version}
                {(multiple ? !item.ready : !usable(item)) && ' · ' + t('web.runtimeOffline')}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          {multiple && (
            <p className="text-xs text-muted-foreground">{t('siteBatch.poolPolicy')}</p>
          )}
        </div>
        {showPool && (
          <div className="min-w-0 space-y-1.5">
            <Label htmlFor={`${fieldId}-pool`}>{t('web.phpPool')}</Label>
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
      </div>
      {environment.runtimeError && (
        <p role="alert" className="text-xs text-destructive wrap-anywhere">
          {environment.runtimeError}
        </p>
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
      <div className="flex flex-wrap items-center gap-2">
        {(unavailable || environment.runtimeError) && (
          <Button type="button" variant="outline" size="sm" onClick={refresh} disabled={loading}>
            <RefreshCw weight="regular" />
            {t('common.refresh')}
          </Button>
        )}
        <Button
          variant="link"
          size="sm"
          className="h-auto max-w-full px-0 whitespace-normal"
          asChild
        >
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
  const { directory, setDirectory, prefix, validDirectory, customDirectory, resetDirectory } =
    environment;
  return (
    <div className="min-w-0 space-y-1.5">
      <div className="flex flex-wrap items-center justify-between gap-1">
        <Label htmlFor={id}>{t('siteLink.root')}</Label>
        {customDirectory && (
          <Button
            type="button"
            variant="link"
            className="h-auto px-0 text-xs"
            onClick={resetDirectory}
          >
            {t('web.followDomain')}
          </Button>
        )}
      </div>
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
          autoComplete="off"
          spellCheck={false}
          maxLength={255}
          placeholder={domain.trim().toLowerCase().replace(/\.+$/, '') || 'example.com'}
          aria-invalid={!validDirectory}
          aria-describedby={validDirectory ? undefined : id + '-invalid'}
          className={prefix ? 'min-w-0 rounded-l-none font-mono' : 'font-mono'}
          onChange={(e) => setDirectory(e.target.value)}
        />
      </div>
      {!validDirectory && (
        <p role="alert" id={id + '-invalid'} className="text-xs text-destructive">
          {t('siteLink.rootRule')}
        </p>
      )}
    </div>
  );
}
