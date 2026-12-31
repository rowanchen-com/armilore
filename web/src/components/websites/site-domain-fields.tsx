import { Plus, X } from '@phosphor-icons/react';
import { useId } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useI18n } from '@/hooks/use-i18n';
import type { useSiteAddress } from './use-site-address';

type Props = ReturnType<typeof useSiteAddress>['names'] & {
  placeholder?: string;
  autoFocus?: boolean;
  maxLength?: number;
};

export function SiteDomainFields({
  domain,
  setDomain,
  aliasValues,
  setAliasValues,
  invalidDomain,
  aliasError,
  placeholder = 'example.com',
  autoFocus,
  maxLength,
}: Props) {
  const { t } = useI18n();
  const id = useId();
  return (
    <div className="grid min-w-0 gap-4">
      <div className="min-w-0 space-y-1.5">
        <Label htmlFor={id + '-domain'} className="text-sm font-medium text-subtle-foreground">
          {t('web.domain')}
        </Label>
        <Input
          id={id + '-domain'}
          required
          autoFocus={autoFocus}
          maxLength={maxLength}
          autoComplete="off"
          inputMode="url"
          spellCheck={false}
          value={domain}
          onChange={(e) => setDomain(e.target.value)}
          placeholder={placeholder}
          aria-invalid={invalidDomain}
          aria-describedby={invalidDomain ? id + '-invalid' : undefined}
        />
        {invalidDomain && (
          <p id={id + '-invalid'} className="text-xs text-destructive">
            {t('siteBatch.domain')}
          </p>
        )}
      </div>
      <div className="min-w-0 space-y-2.5 rounded-md border border-border bg-muted/15 p-3">
        <div className="flex items-center justify-between gap-3">
          <Label className="text-sm font-medium text-foreground">{t('web.aliases')}</Label>
          <Button
            type="button"
            size="icon-lg"
            variant="outline"
            className="shrink-0"
            aria-label={t('web.aliases')}
            title={t('web.aliases')}
            onClick={() => setAliasValues((values) => [...values, ''])}
          >
            <Plus weight="bold" />
          </Button>
        </div>
        <div className="grid gap-2">
          {aliasValues.map((value, index) => (
            <div key={`${id}-alias-${index}`} className="flex min-w-0 items-center gap-2">
              <Input
                id={`${id}-alias-${index}`}
                value={value}
                maxLength={maxLength}
                autoComplete="off"
                inputMode="url"
                spellCheck={false}
                aria-label={`${t('web.aliases')} ${index + 1}`}
                onChange={(e) =>
                  setAliasValues((values) =>
                    values.map((item, current) => (current === index ? e.target.value : item)),
                  )
                }
                placeholder={index === 0 ? 'www.example.com' : 'blog.example.com'}
                aria-invalid={!!aliasError}
                aria-describedby={aliasError ? id + '-aliases-error' : undefined}
              />
              {(aliasValues.length > 1 || value.trim() !== '') && (
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="size-9 shrink-0 text-muted-foreground hover:text-destructive"
                  aria-label={t('common.delete')}
                  title={t('common.delete')}
                  onClick={() =>
                    setAliasValues((values) => {
                      const next = values.filter((_, i) => i !== index);
                      return next.length ? next : [''];
                    })
                  }
                >
                  <X className="size-4" />
                </Button>
              )}
            </div>
          ))}
        </div>
        {aliasError && (
          <p id={id + '-aliases-error'} className="text-xs wrap-anywhere text-destructive">
            {aliasError}
          </p>
        )}
      </div>
    </div>
  );
}
