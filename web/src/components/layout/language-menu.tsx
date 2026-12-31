import { useContext, useEffect, useRef } from 'react';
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
import { LOCALE_OPTIONS, browserLanguage, preloadLocale, type Locale } from '@/lib/i18n';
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

  // Moving across the language list must not download every dictionary on the way.
  const warmup = useRef<number | undefined>(undefined);
  function cancelWarmup() {
    window.clearTimeout(warmup.current);
  }
  useEffect(() => cancelWarmup, []);
  function warmLocale(next: Locale) {
    cancelWarmup();
    if (next !== locale) warmup.current = window.setTimeout(() => preloadLocale(next), 100);
  }

  return (
    <DropdownMenu
      onOpenChange={(open) => {
        if (!open) cancelWarmup();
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
      <DropdownMenuContent
        align={compact ? 'end' : 'start'}
        className="min-w-44 [&_[role=menuitemradio]]:justify-between"
      >
        <DropdownMenuItem
          role="menuitemradio"
          aria-checked={preference === 'auto'}
          onFocus={() => warmLocale(browser)}
          onBlur={cancelWarmup}
          onPointerDown={() => preloadLocale(browser)}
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
            onFocus={() => warmLocale(option.value)}
            onBlur={cancelWarmup}
            onPointerDown={() => preloadLocale(option.value)}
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
