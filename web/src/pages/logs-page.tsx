import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { GlobeHemisphereEast, HardDrives, Key, Scroll } from '@phosphor-icons/react';

import { HostLogsTab } from '@/components/logs/host-logs-tab';
import { PanelAuditTab } from '@/components/logs/panel-audit-tab';
import { FileLogPanel } from '@/components/logs/file-log-panel';
import { PanelTaskLogsTab } from '@/components/logs/panel-task-tab';
import { SshLogsTab } from '@/components/logs/ssh-logs-tab';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useI18n } from '@/hooks/use-i18n';
import { cn } from '@/lib/utils';

const panelTabs = [
  ['operation', 'logs.sub.operation'],
  ['access', 'logs.sub.access'],
  ['system', 'logs.sub.system'],
  ['task', 'logs.sub.task'],
] as const;
const websiteTabs = [
  ['access', 'logs.web.access'],
  ['error', 'logs.web.error'],
] as const;

export function LogsPage() {
  const { t } = useI18n();
  const [params, setParams] = useSearchParams();
  const primaryTab = ['host', 'ssh', 'website'].find((tab) => tab === params.get('tab')) ?? 'panel';
  const tabs = primaryTab === 'panel' ? panelTabs : primaryTab === 'website' ? websiteTabs : [];
  const sub = params.get('sub');
  const panelSub = panelTabs.find(([name]) => name === sub)?.[0] ?? 'operation';
  const websiteSub = websiteTabs.find(([name]) => name === sub)?.[0] ?? 'access';
  function select(tab: string, view?: string, value?: string) {
    const next = new URLSearchParams(params);
    const site = tab === 'website' ? (value ?? params.get('site')) : null;
    for (const key of ['tab', 'sub', 'file', 'site', 'service', 'from', 'until']) next.delete(key);
    if (tab !== 'panel') next.set('tab', tab);
    if (view) next.set('sub', view);
    if (site) next.set('site', site);
    if (view === 'system' && value) next.set('file', value);
    setParams(next);
  }
  const [autoRefreshSec, setAutoRefreshSec] = useState(0);

  return (
    <div className="space-y-4">
      <div className="space-y-3 border-b border-border pb-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Tabs value={primaryTab} onValueChange={(v) => select(v)}>
            <TabsList>
              <TabsTrigger value="panel" className="gap-1.5">
                <Scroll className="size-4" />
                {t('logs.tab.panel')}
              </TabsTrigger>
              <TabsTrigger value="host" className="gap-1.5">
                <HardDrives className="size-4" />
                {t('logs.tab.host')}
              </TabsTrigger>
              <TabsTrigger value="ssh" className="gap-1.5">
                <Key className="size-4" />
                {t('logs.tab.ssh')}
              </TabsTrigger>
              <TabsTrigger value="website" className="gap-1.5">
                <GlobeHemisphereEast className="size-4" />
                {t('logs.tab.website')}
              </TabsTrigger>
            </TabsList>
          </Tabs>
        </div>

        {tabs.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            {tabs.map(([id, key]) => {
              const selected = (primaryTab === 'panel' ? panelSub : websiteSub) === id;
              return (
                <button
                  key={id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => {
                    if (!selected) select(primaryTab, id);
                  }}
                  className={cn(
                    'min-h-8 cursor-pointer rounded-md px-3 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-ring',
                    selected
                      ? 'bg-primary/10 text-primary ring-1 ring-primary/25'
                      : 'text-subtle-foreground hover:bg-card hover:text-foreground',
                  )}
                >
                  {t(key)}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {primaryTab === 'panel' && (panelSub === 'operation' || panelSub === 'access') && (
        <PanelAuditTab
          key={panelSub}
          kind={panelSub === 'operation' ? 'operations' : 'access'}
          autoRefreshSec={autoRefreshSec}
          onAutoRefreshChange={setAutoRefreshSec}
        />
      )}
      {primaryTab === 'panel' && panelSub === 'system' && (
        <FileLogPanel
          kind="system"
          value={params.get('file') ?? ''}
          onChange={(file) => select('panel', 'system', file)}
        />
      )}
      {primaryTab === 'panel' && panelSub === 'task' && (
        <PanelTaskLogsTab autoRefreshSec={autoRefreshSec} onAutoRefreshChange={setAutoRefreshSec} />
      )}
      {primaryTab === 'host' && <HostLogsTab key={params.toString()} />}
      {primaryTab === 'ssh' && (
        <SshLogsTab autoRefreshSec={autoRefreshSec} onAutoRefreshChange={setAutoRefreshSec} />
      )}
      {primaryTab === 'website' && (
        <FileLogPanel
          kind={websiteSub}
          value={params.get('site') ?? ''}
          onChange={(site) => select('website', websiteSub, site)}
        />
      )}
    </div>
  );
}
