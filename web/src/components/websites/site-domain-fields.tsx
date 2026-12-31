import { useI18n } from '@/hooks/use-i18n';
import { DomainRows } from './domain-rows';
import { SITE_DOMAIN_LIMIT } from './domain-values';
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
  issues,
  ...props
}: Props) {
  const { t } = useI18n();
  return (
    <DomainRows
      {...props}
      required
      label={t('web.domain')}
      limit={SITE_DOMAIN_LIMIT}
      limitMessage={t('web.aliasLimit')}
      values={[domain, ...aliasValues]}
      issues={issues}
      onChange={([first, ...rest]) => {
        if (first !== domain) setDomain(first);
        else setAliasValues(rest);
      }}
    />
  );
}
