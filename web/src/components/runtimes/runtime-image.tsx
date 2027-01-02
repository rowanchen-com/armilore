import { useId } from 'react';
import { FormField } from '@/components/common/form-section';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  NativeSelect,
  NativeSelectOptGroup,
  NativeSelectOption,
} from '@/components/ui/native-select';
import { useI18n } from '@/hooks/use-i18n';
import { findExtension, splitSelection, validPiePackage } from '@/lib/apps/extensions';
import type { AppPackage } from '@/lib/apps/types';

interface Props {
  app: AppPackage;
  version: string;
  image?: string;
  customLayer?: boolean;
  extensions?: string;
  loading?: boolean;
  error?: string;
  retry?: () => void;
  disabled?: boolean;
  onSelect?: (version: string) => void;
}

function groupedVersions(versions: string[]) {
  const series = new Map<string, string[]>();
  for (const version of versions) {
    const key = version.match(/^\d+\.\d+(?=\.|$)/)?.[0] ?? version;
    const releases = series.get(key) ?? [];
    releases.push(version);
    series.set(key, releases);
  }
  return [...series];
}

export function RuntimeImage({
  app,
  version,
  image,
  customLayer,
  extensions,
  loading,
  error,
  retry,
  disabled,
  onSelect,
}: Props) {
  const { t } = useI18n();
  const id = useId();
  const catalog = app.extensions;
  // A package alias for a prebuilt module does not trigger a new PIE layer.
  const hasLayer =
    customLayer ??
    (catalog &&
      splitSelection(extensions ?? '').some(
        (token) => validPiePackage(token) && !findExtension(catalog, token),
      ));
  return (
    <div className="grid min-w-0 gap-4 sm:grid-cols-2">
      <FormField label={t('runtime.source')} htmlFor={id + '-source'}>
        <Input id={id + '-source'} readOnly value={t('runtime.store')} />
      </FormField>
      <FormField
        label={t('runtime.version', { name: app.name })}
        htmlFor={id + '-version'}
        required={!!onSelect}
      >
        {onSelect ? (
          <NativeSelect
            id={id + '-version'}
            value={version}
            required
            disabled={disabled}
            onChange={(event) => onSelect(event.target.value)}
          >
            {!app.versions.includes(version) && (
              <NativeSelectOption value={version} disabled>
                {version}
              </NativeSelectOption>
            )}
            {groupedVersions(app.versions).map(([series, releases]) => (
              <NativeSelectOptGroup key={series} label={series}>
                {releases.map((release) => (
                  <NativeSelectOption key={release} value={release}>
                    {release}
                    {release === app.version && ' · ' + t('apps.recommended')}
                  </NativeSelectOption>
                ))}
              </NativeSelectOptGroup>
            ))}
          </NativeSelect>
        ) : (
          <Input id={id + '-version'} value={version} readOnly />
        )}
      </FormField>
      <FormField
        className="col-span-full"
        label={t('containers.image')}
        htmlFor={id + '-image'}
        extra={hasLayer && <Badge variant="info">{t('runtime.pieLayer')}</Badge>}
      >
        <Input
          id={id + '-image'}
          value={loading ? t('common.loading') : image || '—'}
          title={image}
          aria-busy={loading}
          readOnly
          className="font-mono text-xs"
        />
        {error && (
          <Alert variant="warning">
            <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
              {error}
              <Button type="button" size="sm" variant="outline" onClick={retry} disabled={disabled}>
                {t('common.refresh')}
              </Button>
            </AlertDescription>
          </Alert>
        )}
      </FormField>
    </div>
  );
}
