import { Check, CaretDown as ChevronDown, Translate as Languages } from '@phosphor-icons/react';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useI18n } from '@/hooks/use-i18n';
import { LOCALE_OPTIONS } from '@/lib/i18n';
import { cn } from '@/lib/utils';

export function LanguageMenu({
  compact = false,
  bordered = false,
}: {
  compact?: boolean;
  bordered?: boolean;
}) {
  const { locale, setLocale, t } = useI18n();
  const current = LOCALE_OPTIONS.find((option) => option.value === locale) ?? LOCALE_OPTIONS[0];

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant={bordered ? 'outline' : 'ghost'}
          size={compact ? 'icon' : 'default'}
          className={compact ? undefined : 'min-w-[116px] justify-between gap-1.5 px-2.5'}
          aria-label={t('common.language')}
        >
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
            <Languages className="size-4 text-subtle-foreground" />
            {!compact && <span className="text-sm">{current.label}</span>}
          </span>
          {!compact && (
            <ChevronDown weight="bold" className="size-3 shrink-0 text-muted-foreground" />
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align={compact ? 'end' : 'start'}
        className={compact ? 'min-w-[136px]' : 'min-w-0 w-(--radix-dropdown-menu-trigger-width)'}
      >
        {LOCALE_OPTIONS.map((option) => (
          <DropdownMenuItem
            key={option.value}
            onSelect={() => setLocale(option.value)}
            className={cn(option.value === locale && 'font-medium text-primary')}
          >
            {option.label}
            {option.value === locale && <Check weight="bold" className="size-3.5 text-primary" />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
