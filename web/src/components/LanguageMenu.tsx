import { Check, ChevronDown, Languages } from 'lucide-react';
import { LOCALE_OPTIONS } from '@/lib/i18n';
import { useTheme } from '@/contexts/ThemeContext';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Button } from '@/components/ui/button';

export function LanguageMenu({ compact = false }: { compact?: boolean }) {
  const { locale, setLocale } = useTheme();
  const current = LOCALE_OPTIONS.find((o) => o.value === locale) ?? LOCALE_OPTIONS[0];

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          size={compact ? 'icon' : 'default'}
          className={compact ? '' : 'min-w-[124px] justify-between gap-2 px-3'}
          aria-label="Language"
        >
          <span className="inline-flex items-center gap-2">
            <Languages className="h-4 w-4 text-[var(--ar-text-secondary)]" />
            {!compact && <span className="text-[var(--ar-fs-sm)]">{current.label}</span>}
          </span>
          {!compact && <ChevronDown className="h-3.5 w-3.5 text-[var(--ar-text-muted)]" />}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className={compact ? 'min-w-[136px]' : 'w-[var(--radix-dropdown-menu-trigger-width)]'}
      >
        {LOCALE_OPTIONS.map((opt) => (
          <DropdownMenuItem
            key={opt.value}
            onClick={() => setLocale(opt.value)}
            className={locale === opt.value ? 'font-medium text-[var(--ar-accent)]' : ''}
          >
            <span>{opt.label}</span>
            {locale === opt.value && <Check className="h-3.5 w-3.5 text-[var(--ar-accent)]" />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
