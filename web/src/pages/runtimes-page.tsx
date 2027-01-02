import { useSearchParams } from 'react-router';

import { FastCgiRuntimes } from '@/components/runtimes/fastcgi-runtimes';
import { DaemonsTab } from '@/components/system/daemons-tab';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useI18n } from '@/hooks/use-i18n';
import { usePanelTab } from '@/hooks/use-panel-cache-state';
import { serviceRuntimes } from '@/lib/service-runtimes';

const runtimes = [{ id: 'php', label: 'PHP' }, ...serviceRuntimes] as const;

export function RuntimesPage() {
  const { t } = useI18n();
  const [params, setParams] = useSearchParams();
  const tab = usePanelTab(
    'runtimes',
    params.get('tab'),
    runtimes.map(({ id }) => id),
    'php',
  );

  return (
    <Tabs className="gap-grid" value={tab} onValueChange={(tab) => setParams({ tab })}>
      <TabsList aria-label={t('nav.runtimes')}>
        {runtimes.map(({ id, label }) => (
          <TabsTrigger key={id} value={id} className="min-w-20">
            {label}
          </TabsTrigger>
        ))}
      </TabsList>
      <TabsContent value="php" className="min-w-0">
        <FastCgiRuntimes />
      </TabsContent>
      {serviceRuntimes.map(({ id }) => (
        <TabsContent key={id} value={id} className="min-w-0">
          <DaemonsTab runtime={id} />
        </TabsContent>
      ))}
    </Tabs>
  );
}
