import { SiteDomainFields } from '../site-domain-fields';
import { Switch } from '@/components/ui/switch';
import { FormSection } from '@/components/common/form-section';
import { useI18n } from '@/hooks/use-i18n';
import type { WorkbenchForm } from './use-workbench-form';

export function DomainsTab({ address, ipv6, setIpv6 }: WorkbenchForm['domains']) {
  const { t } = useI18n();
  return (
    <FormSection>
      <SiteDomainFields {...address.names} />
      <label className="flex items-center justify-between gap-2 text-sm">
        {t('web.ipv6')}
        <Switch
          checked={ipv6 || address.requiresIpv6}
          disabled={address.requiresIpv6}
          onCheckedChange={setIpv6}
        />
      </label>
    </FormSection>
  );
}
