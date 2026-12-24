import { Check, ChevronDown, Languages } from 'lucide-react';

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

export function LanguageMenu({ compact = false }: { compact?: boolean }) {
  const { locale, setLocale, t } = useI18n();
  const current = LOCALE_OPTIONS.find((option) => option.value === locale) ?? LOCALE_OPTIONS[0];

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          size={compact ? 'icon' : 'default'}
          className={compact ? undefined : 'min-w-[124px] justify-between gap-2 px-3'}
          aria-label={t('common.language')}
        >
          <span className="inline-flex items-center gap-2">
            <Languages className="text-subtle-foreground" />
            {!compact && current.label}
          </span>
          {!compact && <ChevronDown className="size-3.5 text-muted-foreground" />}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className={compact ? 'min-w-[136px]' : 'w-(--radix-dropdown-menu-trigger-width)'}
      >
        {LOCALE_OPTIONS.map((option) => (
          <DropdownMenuItem
            key={option.value}
            onSelect={() => setLocale(option.value)}
            className={cn(option.value === locale && 'font-medium text-primary')}
          >
            {option.label}
            {option.value === locale && <Check className="size-3.5 text-primary" />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
