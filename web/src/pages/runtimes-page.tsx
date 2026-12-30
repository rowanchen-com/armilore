import { useSearchParams } from 'react-router';
import { CapabilityAppsCard } from '@/components/apps/capability-apps-card';
import { DaemonsTab } from '@/components/system/daemons-tab';
import { useAuth } from '@/hooks/use-auth';
import { useI18n } from '@/hooks/use-i18n';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

const RUNTIME_GROUPS = ['runtime', 'language'];

export function RuntimesPage() {
  const { t } = useI18n();
  const { isAdmin } = useAuth();
  const [params, setParams] = useSearchParams();
  const projects = isAdmin && params.get('tab') === 'projects';

  return (
    <Tabs
      value={projects ? 'projects' : 'runtimes'}
      onValueChange={(tab) => setParams(tab === 'projects' ? { tab } : {})}
      className="space-y-grid"
    >
      <TabsList>
        <TabsTrigger value="runtimes">{t('nav.runtimes')}</TabsTrigger>
        {isAdmin && <TabsTrigger value="projects">{t('runtime.projectHosting')}</TabsTrigger>}
      </TabsList>
      <TabsContent value="runtimes" className="space-y-grid">
        <CapabilityAppsCard title={t('nav.runtimes')} groups={RUNTIME_GROUPS} />
      </TabsContent>
      {isAdmin && (
        <TabsContent value="projects" className="space-y-grid">
          <DaemonsTab projects focus={params.get('project')} />
        </TabsContent>
      )}
    </Tabs>
  );
}
