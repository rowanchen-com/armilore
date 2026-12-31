import { Link } from 'react-router';
import { ArrowsClockwise } from '@phosphor-icons/react';

import { FormField } from '@/components/common/form-section';
import { Button } from '@/components/ui/button';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { useI18n } from '@/hooks/use-i18n';
import type { ProxyTarget } from './proxy-targets';
import { useProxyTargets } from './use-proxy-targets';

export function SiteDeploymentField({
  value,
  source = 'apps',
  onChange,
}: {
  value: string;
  source?: 'projects' | 'apps';
  onChange: (target: ProxyTarget | undefined) => void;
}) {
  const { t } = useI18n();
  const { groups, loading, refresh } = useProxyTargets(source);
  const targets = groups[source]?.targets ?? [];
  const isApp = source === 'apps';
  const label = t(isApp ? 'web.deploymentApp' : 'runtime.projectHosting');
  const selected = targets.find((target) => target.key === value);

  return (
    <FormField
      label={label}
      required
      extra={
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          disabled={loading}
          onClick={refresh}
          title={t('common.refresh')}
          aria-label={t('common.refresh')}
        >
          <ArrowsClockwise className={loading ? 'motion-safe:animate-spin' : undefined} />
        </Button>
      }
    >
      <NativeSelect
        aria-label={label}
        value={selected?.key ?? ''}
        onChange={(event) =>
          onChange(targets.find((target) => target.key === event.currentTarget.value))
        }
      >
        <NativeSelectOption value="">
          {loading ? t('common.loading') : isApp ? t('web.deploymentChooseApp') : label}
        </NativeSelectOption>
        {targets.map((target) => (
          <NativeSelectOption key={target.key} value={target.key}>
            {target.name} · {target.port}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      {selected && (
        <p className="text-xs text-muted-foreground">
          {selected.scheme}://127.0.0.1:{selected.port}
        </p>
      )}
      <div className="flex flex-wrap gap-2 text-xs text-muted-foreground">
        {groups[source]?.error ? (
          <span role="alert">{t('web.proxyLoadFailed', { source: label })}</span>
        ) : (
          !loading &&
          (!targets.length || (value && !selected)) && (
            <span>{t(isApp ? 'web.deploymentNoApp' : 'project.empty')}</span>
          )
        )}
        <Link
          className="text-(--link) hover:underline"
          to={isApp ? '/apps' : '/system?tab=projects'}
          target="_blank"
          rel="noopener noreferrer"
        >
          {t(isApp ? 'nav.apps' : 'runtime.projectHosting')}
        </Link>
      </div>
    </FormField>
  );
}
