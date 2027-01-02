import { usePanelTab } from '@/hooks/use-panel-cache-state';
import { useSearchParams } from 'react-router';

import { AccountsTab } from '@/components/system/accounts-tab';
import { DaemonsTab } from '@/components/system/daemons-tab';
import { DistroTab } from '@/components/system/distro-tab';
import { KernelSwapTab } from '@/components/system/kernel-swap-tab';
import { OverviewTab } from '@/components/system/overview-tab';
import { SshToolboxTab } from '@/components/system/ssh-toolbox-tab';
import { ProcessTab } from '@/components/system/process-tab';
import { HostTools } from '@/components/system/host-tools';
import { StorageTab } from '@/components/system/storage-tab';
import { SystemServicesTab } from '@/components/system/system-services-tab';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useI18n } from '@/hooks/use-i18n';
import { useAuth } from '@/hooks/use-auth';

const tabs = [
  ['overview', 'sysx.tabOverview', OverviewTab, false],
  ['processes', 'sysx.processes', ProcessTab, true],
  ['tools', 'sysx.tools', HostTools, true],
  ['distro', 'sysx.tabDistro', DistroTab, true],
  ['ssh', 'sysx.tabSsh', SshToolboxTab, true],
  ['kernel', 'sysx.tabKernel', KernelSwapTab, true],
  ['daemons', 'sysx.tabDaemons', DaemonsTab, true],
  ['projects', 'runtime.projectHosting', DaemonsTab, true],
  ['services', 'sysx.tabServices', SystemServicesTab, true],
  ['storage', 'sysx.tabStorage', StorageTab, true],
  ['accounts', 'sysx.tabAccounts', AccountsTab, true],
] as const;

export function SystemPage() {
  const { t } = useI18n();
  const { isAdmin } = useAuth();
  const [params, setParams] = useSearchParams();
  const visibleTabs = tabs.filter(([, , , adminOnly]) => !adminOnly || isAdmin);
  const tab = usePanelTab(
    'system',
    params.get('tab'),
    visibleTabs.map(([name]) => name),
    'overview',
  );
  return (
    <Tabs
      value={tab}
      className="gap-grid"
      onValueChange={(name) => {
        const next = new URLSearchParams(params);
        next.delete('daemon');
        next.delete('project');
        next.set('tab', name);
        setParams(next);
      }}
    >
      <TabsList className="max-w-full overflow-x-auto">
        {visibleTabs.map(([name, key]) => (
          <TabsTrigger key={name} value={name}>
            {t(key)}
          </TabsTrigger>
        ))}
      </TabsList>
      {visibleTabs.map(([name, , Content]) => (
        <TabsContent key={name} value={name} className="space-y-grid">
          {name === 'daemons' ? (
            <DaemonsTab focus={params.get('daemon')} />
          ) : name === 'projects' ? (
            <DaemonsTab projects focus={params.get('project')} />
          ) : (
            <Content />
          )}
        </TabsContent>
      ))}
    </Tabs>
  );
}
