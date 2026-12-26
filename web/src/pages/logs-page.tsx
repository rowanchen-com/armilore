import { useState } from 'react';
import { GlobeHemisphereEast, HardDrives, Key, Scroll } from '@phosphor-icons/react';

import { HostLogsTab } from '@/components/logs/host-logs-tab';
import { PanelAccessLogsTab } from '@/components/logs/panel-access-tab';
import { PanelOperationLogsTab } from '@/components/logs/panel-operation-tab';
import { PanelSystemLogsTab } from '@/components/logs/panel-system-tab';
import { PanelTaskLogsTab } from '@/components/logs/panel-task-tab';
import { SshLogsTab } from '@/components/logs/ssh-logs-tab';
import { WebsiteLogsTab, type WebsiteLogKind } from '@/components/logs/website-logs-tab';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useI18n } from '@/hooks/use-i18n';
import { cn } from '@/lib/utils';

type PrimaryTab = 'panel' | 'host' | 'ssh' | 'website';
type PanelSubTab = 'operation' | 'access' | 'system' | 'task';

export function LogsPage() {
  const { t } = useI18n();

  const [primaryTab, setPrimaryTab] = useState<PrimaryTab>('panel');
  const [panelSub, setPanelSub] = useState<PanelSubTab>('operation');
  const [websiteSub, setWebsiteSub] = useState<WebsiteLogKind>('access');
  const [autoRefreshSec, setAutoRefreshSec] = useState(0);

  return (
    <div className="space-y-4">
      <div className="space-y-3 border-b border-border pb-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Tabs value={primaryTab} onValueChange={(v) => setPrimaryTab(v as PrimaryTab)}>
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

        {primaryTab === 'panel' && (
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                ['operation', 'logs.sub.operation'],
                ['access', 'logs.sub.access'],
                ['system', 'logs.sub.system'],
                ['task', 'logs.sub.task'],
              ] as const
            ).map(([id, key]) => (
              <button
                key={id}
                type="button"
                onClick={() => setPanelSub(id)}
                className={cn(
                  'cursor-pointer rounded-[7px] px-3 py-1.5 text-[13px] font-medium transition-colors',
                  panelSub === id
                    ? 'bg-primary text-primary-foreground'
                    : 'text-subtle-foreground hover:bg-muted hover:text-foreground',
                )}
              >
                {t(key)}
              </button>
            ))}
          </div>
        )}

        {primaryTab === 'website' && (
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                ['access', 'logs.web.access'],
                ['error', 'logs.web.error'],
              ] as const
            ).map(([id, key]) => (
              <button
                key={id}
                type="button"
                onClick={() => setWebsiteSub(id)}
                className={cn(
                  'cursor-pointer rounded-[7px] px-3 py-1.5 text-[13px] font-medium transition-colors',
                  websiteSub === id
                    ? 'bg-primary text-primary-foreground'
                    : 'text-subtle-foreground hover:bg-muted hover:text-foreground',
                )}
              >
                {t(key)}
              </button>
            ))}
          </div>
        )}
      </div>

      {primaryTab === 'panel' && panelSub === 'operation' && (
        <PanelOperationLogsTab
          autoRefreshSec={autoRefreshSec}
          onAutoRefreshChange={setAutoRefreshSec}
        />
      )}
      {primaryTab === 'panel' && panelSub === 'access' && (
        <PanelAccessLogsTab
          autoRefreshSec={autoRefreshSec}
          onAutoRefreshChange={setAutoRefreshSec}
        />
      )}
      {primaryTab === 'panel' && panelSub === 'system' && <PanelSystemLogsTab />}
      {primaryTab === 'panel' && panelSub === 'task' && (
        <PanelTaskLogsTab
          autoRefreshSec={autoRefreshSec}
          onAutoRefreshChange={setAutoRefreshSec}
        />
      )}
      {primaryTab === 'host' && <HostLogsTab />}
      {primaryTab === 'ssh' && (
        <SshLogsTab autoRefreshSec={autoRefreshSec} onAutoRefreshChange={setAutoRefreshSec} />
      )}
      {primaryTab === 'website' && <WebsiteLogsTab kind={websiteSub} />}
    </div>
  );
}
