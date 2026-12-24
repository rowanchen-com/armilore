import { CapabilityAppsCard } from '@/components/capability-apps-card';
import { useI18n } from '@/hooks/use-i18n';

const RUNTIME_GROUPS = ['runtime', 'language'];

export function RuntimesPage() {
  const { t } = useI18n();

  return (
    <div className="space-y-grid">
      <CapabilityAppsCard title={t('nav.runtimes')} groups={RUNTIME_GROUPS} />
    </div>
  );
}
