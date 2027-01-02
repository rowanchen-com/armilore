import { useSearchParams } from 'react-router';

import { useAppCatalog } from '@/components/apps/use-app-catalog';
import { FastCgiRuntimes } from '@/components/runtimes/fastcgi-runtimes';
import { runtimeProtocol, runtimeTypes } from '@/components/runtimes/runtime-types';
import { DaemonsTab } from '@/components/system/daemons-tab';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useI18n } from '@/hooks/use-i18n';
import { usePanelTab } from '@/hooks/use-panel-cache-state';
import { serviceRuntimes } from '@/lib/service-runtimes';

export function RuntimesPage() {
  const { t } = useI18n();
  const [params, setParams] = useSearchParams();
  const catalog = useAppCatalog({ pollIdle: true, trackProgress: true });
  const runtimes = runtimeTypes([...catalog.apps, ...catalog.installed]);
  const instance = params.get('instance');
  const linked = instance && catalog.installed.find((item) => String(item.install_id) === instance);
  const linkedProtocol = linked && runtimeProtocol(linked);
  const requested = params.get('tab') ?? runtimes.find((type) => type.protocol === linkedProtocol)?.tab ?? null;
  // Preserve links to the pre-existing host process views. Store capabilities
  // always take precedence when a matching container runtime becomes available.
  const legacy =
    !runtimes.some((type) => type.tab === requested) &&
    serviceRuntimes.some((service) => service.id === requested);
  const hostType = legacy ? requested : params.get('language');
  const language = serviceRuntimes.find((type) => type.id === hostType) ?? serviceRuntimes[0];
  const tab = usePanelTab(
    'runtimes',
    legacy ? 'projects' : requested,
    [...runtimes.map((type) => type.tab), 'projects'],
    runtimes[0].tab,
  );

  return (
    <Tabs className="gap-grid" value={tab} onValueChange={(tab) => setParams({ tab })}>
      <TabsList aria-label={t('nav.runtimes')}>
        {runtimes.map(({ protocol, tab, label }) => (
          <TabsTrigger key={protocol} value={tab} className="min-w-20 flex-none">
            {label}
          </TabsTrigger>
        ))}
        <TabsTrigger value="projects" className="min-w-48 flex-none">
          {t('runtime.projectHosting')}
        </TabsTrigger>
      </TabsList>
      {runtimes.map(({ protocol, tab }) => (
        <TabsContent key={protocol} value={tab} className="min-w-0">
          <FastCgiRuntimes catalog={catalog} protocol={protocol} tab={tab} />
        </TabsContent>
      ))}
      <TabsContent value="projects" className="min-w-0 space-y-3">
        <NativeSelect
          aria-label={t('nav.runtimes')}
          wrapperClassName="w-48 max-w-full"
          value={language.id}
          onChange={(event) => setParams({ tab: 'projects', language: event.target.value })}
        >
          {serviceRuntimes.map(({ id, label }) => (
            <NativeSelectOption value={id} key={id}>
              {label}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <DaemonsTab key={language.id} runtime={language.id} />
      </TabsContent>
    </Tabs>
  );
}
