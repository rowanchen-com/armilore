import { useId } from 'react';
import { useI18n } from '@/hooks/use-i18n';

export type SiteType = 'deployment' | 'runtime' | 'static' | 'proxy' | 'subsite' | 'stream';

export function SiteTypeField({
  value,
  onChange,
  includeStream = true,
  includeExtended = true,
}: {
  value: string;
  onChange: (value: SiteType) => void;
  includeStream?: boolean;
  includeExtended?: boolean;
}) {
  const { t } = useI18n();
  const id = useId();
  const options = [
    ['deployment', t('web.typeDeployment')],
    ['runtime', t('web.typeRuntime')],
    ['static', t('web.typeStatic')],
    ['proxy', t('web.typeProxy')],
    ['subsite', t('web.typeSubsite')],
    ['stream', t('web.typeStream')],
  ] as const;
  const visibleOptions = options.filter(
    ([type]) =>
      (includeStream || type !== 'stream') &&
      (includeExtended || !['deployment', 'subsite'].includes(type)),
  );
  return (
    <fieldset
      className={`grid min-w-0 grid-cols-2 gap-1 rounded-lg border border-border-strong bg-accent/55 p-1 text-subtle-foreground sm:grid-cols-3 ${includeExtended ? 'lg:grid-cols-6' : ''}`}
    >
      <legend className="sr-only">{t('web.type')}</legend>
      {visibleOptions.map(([type, label]) => (
        <label key={type} className="flex min-w-0 cursor-pointer">
          <input
            type="radio"
            className="peer sr-only"
            name={id}
            checked={value === type}
            onChange={() => onChange(type)}
          />
          <span className="flex min-h-control flex-1 items-center justify-center rounded-md border border-transparent px-2 py-1 text-center text-sm font-medium wrap-anywhere transition-colors peer-not-checked:hover:border-border-strong peer-not-checked:hover:bg-muted peer-not-checked:hover:text-foreground peer-checked:border-primary peer-checked:bg-card peer-checked:text-primary peer-focus-visible:outline-2 peer-focus-visible:outline-offset-1 peer-focus-visible:outline-ring">
            {label}
          </span>
        </label>
      ))}
    </fieldset>
  );
}
