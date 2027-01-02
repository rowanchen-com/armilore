import { MagnifyingGlass, X } from '@phosphor-icons/react';
import { Input } from '@/components/ui/input';
import { useI18n } from '@/hooks/use-i18n';
import { cn } from '@/lib/utils';

export function SearchField({
  id,
  value,
  onChange,
  label,
  className,
  disabled,
  maxLength,
  size = 'default',
}: {
  id?: string;
  value: string;
  onChange: (query: string) => void;
  label: string;
  className?: string;
  disabled?: boolean;
  maxLength?: number;
  size?: 'default' | 'sm';
}) {
  const { t } = useI18n();
  const compact = size === 'sm';
  return (
    <div
      data-slot="search-field"
      className={cn('relative block w-full min-w-0 sm:w-64', className)}
    >
      <MagnifyingGlass
        aria-hidden
        className={cn(
          'pointer-events-none absolute top-1/2 -translate-y-1/2 text-muted-foreground',
          compact ? 'left-2.5 size-3.5' : 'left-3 size-4',
        )}
      />
      <Input
        id={id}
        type="search"
        aria-label={label}
        placeholder={label}
        className={cn(
          compact ? 'h-8 text-sm' : undefined,
          compact ? (value ? 'pr-7 pl-8' : 'pl-8') : value ? 'pr-8 pl-9' : 'pl-9',
        )}
        value={value}
        disabled={disabled}
        maxLength={maxLength}
        onChange={(event) => onChange(event.target.value)}
      />
      {value && !disabled && (
        <button
          type="button"
          aria-label={t('common.clearFilters')}
          title={t('common.clearFilters')}
          onClick={() => onChange('')}
          className={cn(
            'absolute top-1/2 right-1.5 inline-flex -translate-y-1/2 cursor-pointer items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground',
            compact ? 'size-5' : 'size-6',
          )}
        >
          <X weight="bold" className={compact ? 'size-3' : 'size-3.5'} />
        </button>
      )}
    </div>
  );
}
