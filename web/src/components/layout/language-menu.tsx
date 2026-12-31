import { useContext } from 'react';
import { Check, CaretDown as ChevronDown, Translate as Languages } from '@phosphor-icons/react';

import { Spinner } from '@/components/ui/spinner';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { LanguagePendingContext, useI18n } from '@/hooks/use-i18n';
import { LOCALE_OPTIONS, browserLanguage, preloadLocale } from '@/lib/i18n';
import { cn } from '@/lib/utils';

export function LanguageMenu({
  compact = false,
  bordered = false,
}: {
  compact?: boolean;
  bordered?: boolean;
}) {
  const { locale, preference, setLocale, t } = useI18n();
  const switching = useContext(LanguagePendingContext);
  const current = LOCALE_OPTIONS.find((option) => option.value === locale) ?? LOCALE_OPTIONS[0];
  const browser = browserLanguage(locale);

  return (
    <DropdownMenu
      onOpenChange={(open) => {
        // Warm just one likely alternative when the user opens the menu.
        if (open) preloadLocale(browser !== locale ? browser : 'en');
      }}
    >
      <DropdownMenuTrigger asChild>
        <Button
          variant={bordered ? 'outline' : 'ghost'}
          size={compact ? 'icon' : 'default'}
          className={compact ? undefined : 'min-w-[116px] justify-between gap-1.5 px-2.5'}
          aria-label={t('common.language') + ' · ' + current.label}
          aria-busy={switching}
        >
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
            {switching ? <Spinner /> : <Languages className="size-4 text-subtle-foreground" />}
            {!compact && (
              <span lang={locale} className="text-sm">
                {current.label}
              </span>
            )}
          </span>
          {!compact && (
            <ChevronDown weight="bold" className="size-3 shrink-0 text-muted-foreground" />
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align={compact ? 'end' : 'start'} className="min-w-40">
        <DropdownMenuItem
          role="menuitemradio"
          aria-checked={preference === 'auto'}
          onFocus={() => preloadLocale(browser)}
          onPointerEnter={() => preloadLocale(browser)}
          onSelect={() => setLocale('auto')}
          className={cn(preference === 'auto' && 'font-medium text-primary')}
        >
          {t('common.browserLanguage')}
          {preference === 'auto' && <Check weight="bold" className="size-3.5 text-primary" />}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {LOCALE_OPTIONS.map((option) => (
          <DropdownMenuItem
            key={option.value}
            lang={option.value}
            role="menuitemradio"
            aria-checked={option.value === preference}
            onFocus={() => preloadLocale(option.value)}
            onPointerEnter={() => preloadLocale(option.value)}
            onSelect={() => setLocale(option.value)}
            className={cn(option.value === preference && 'font-medium text-primary')}
          >
            {option.label}
            {option.value === preference && (
              <Check weight="bold" className="size-3.5 text-primary" />
            )}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
