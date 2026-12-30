import { useId } from 'react';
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
  aliases,
  setAliases,
  invalidDomain,
  aliasError,
  placeholder = 'example.com',
  autoFocus,
  maxLength,
}: Props) {
  const { t } = useI18n();
  const id = useId();
  return (
    <div className="grid min-w-0 gap-3 sm:grid-cols-2">
      <div className="min-w-0 space-y-1.5">
        <Label htmlFor={id + '-domain'} className="text-xs font-medium text-subtle-foreground">
          {t('web.domain')}
        </Label>
        <Input
          id={id + '-domain'}
          required
          autoFocus={autoFocus}
          maxLength={maxLength}
          autoComplete="off"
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
      <div className="min-w-0 space-y-1.5">
        <Label htmlFor={id + '-aliases'} className="text-xs font-medium text-subtle-foreground">
          {t('web.aliases')}
        </Label>
        <Input
          id={id + '-aliases'}
          value={aliases}
          autoComplete="off"
          onChange={(e) => setAliases(e.target.value)}
          placeholder="www.example.com, blog.example.com"
          aria-invalid={!!aliasError}
          aria-describedby={aliasError ? id + '-aliases-error' : undefined}
        />
        {aliasError && (
          <p id={id + '-aliases-error'} className="text-xs wrap-anywhere text-destructive">
            {aliasError}
          </p>
        )}
      </div>
    </div>
  );
}
