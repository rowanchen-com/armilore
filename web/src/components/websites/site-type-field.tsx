import { useId } from 'react';
import { useI18n } from '@/hooks/use-i18n';

export type SiteType = 'static' | 'php' | 'proxy';

export function SiteTypeField({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: SiteType) => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const options = [
    ['static', t('web.typeStatic')],
    ['php', 'PHP-FPM'],
    ['proxy', t('web.typeProxy')],
  ] as const;
  return (
    <fieldset className="grid min-w-0 grid-cols-3 gap-1 rounded-lg border border-border/80 bg-muted p-1">
      <legend className="sr-only">{t('web.type')}</legend>
      {options.map(([type, label]) => (
        <label key={type} className="flex min-w-0 cursor-pointer">
          <input
            type="radio"
            className="peer sr-only"
            name={id}
            checked={value === type}
            onChange={() => onChange(type)}
          />
          <span className="flex min-h-control flex-1 items-center justify-center rounded-md border border-transparent px-2 py-1 text-center text-sm font-medium text-subtle-foreground transition-[color,background-color,border-color] hover:text-foreground peer-checked:border-border/80 peer-checked:bg-card peer-checked:text-foreground peer-checked:shadow-xs peer-focus-visible:ring-2 peer-focus-visible:ring-ring/50 dark:peer-checked:border-white/[0.1] dark:peer-checked:bg-accent wrap-anywhere">
            {label}
          </span>
        </label>
      ))}
    </fieldset>
  );
}
