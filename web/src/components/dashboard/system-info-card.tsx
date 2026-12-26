import { useState } from 'react';
import { Eye, EyeSlash as EyeOff, FloppyDisk as Save } from '@phosphor-icons/react';

import { AsyncButton } from '@/components/async-button';
import { CopyButton } from '@/components/copy-button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { useI18n } from '@/hooks/use-i18n';
import { formatUptime } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { InfoTab, OverviewSnapshot } from './types';

export function SystemInfoCard({
  snap,
  isAdmin,
  memo,
  onMemoChange,
  onSaveMemo,
}: {
  snap?: OverviewSnapshot;
  isAdmin: boolean;
  memo: string;
  onMemoChange: (next: string) => void;
  onSaveMemo: () => Promise<void>;
}) {
  const { t } = useI18n();
  const [infoTab, setInfoTab] = useState<InfoTab>('info');
  const [hideIp, setHideIp] = useState(false);

  const systemInfo: [label: string, value: string, mono: boolean][] = [
    [t('dash.hostname'), snap?.host.hostname || '—', false],
    [
      t('dash.os'),
      snap ? `${snap.host.platform} ${snap.host.platform_version}`.trim() : '—',
      false,
    ],
    [t('dash.kernel'), snap?.host.kernel_version || '—', true],
    [t('dash.arch'), snap?.host.kernel_arch || '—', true],
    [t('dash.ip'), hideIp ? '•••.•••.•••.•••' : snap?.host.ips?.[0] || '127.0.0.1', true],
    [t('dash.uptime'), snap ? formatUptime(snap.host.uptime, t) : '—', false],
    [t('dash.procs'), snap ? String(snap.host.procs) : '—', true],
  ];
  const hostSummary = `${snap?.host.hostname || ''} | ${snap?.host.platform || ''} | ${snap?.host.ips?.[0] || ''}`;

  return (
    <Card className="flex flex-auto flex-col">
      <CardHeader>
        <Tabs value={infoTab} onValueChange={(value) => setInfoTab(value as InfoTab)}>
          <TabsList>
            <TabsTrigger value="info">{t('dash.systemInfo')}</TabsTrigger>
            <TabsTrigger value="memo">{t('dash.memo')}</TabsTrigger>
          </TabsList>
        </Tabs>
        {infoTab === 'info' && (
          <div className="flex items-center gap-1">
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={() => setHideIp((v) => !v)}
              title={t('dash.toggleIp')}
            >
              {hideIp ? <EyeOff /> : <Eye />}
            </Button>
            <CopyButton variant="ghost" size="icon-sm" text={hostSummary} />
          </div>
        )}
      </CardHeader>
      <CardContent className="flex flex-auto flex-col">
        {infoTab === 'info' ? (
          <dl className="flex flex-auto flex-col divide-y divide-border text-sm">
            {systemInfo.map(([label, value, mono]) => (
              <div key={label} className="flex flex-auto items-center justify-between gap-4 py-2.5">
                <dt className="shrink-0 text-muted-foreground">{label}</dt>
                <dd
                  title={value}
                  className={cn(
                    'min-w-0 text-right font-medium break-words text-foreground',
                    mono && 'font-mono tabular-nums',
                  )}
                >
                  {value}
                </dd>
              </div>
            ))}
          </dl>
        ) : (
          <div className="flex flex-auto flex-col gap-3">
            {!isAdmin && (
              <Alert variant="warning" className="text-xs text-subtle-foreground">
                <AlertDescription>{t('dash.memoReadOnly')}</AlertDescription>
              </Alert>
            )}
            <Textarea
              value={memo}
              readOnly={!isAdmin}
              onChange={(e) => {
                if (isAdmin) onMemoChange(e.target.value);
              }}
              placeholder={t('dash.memoPlaceholder')}
              className="min-h-[196px] flex-auto"
            />
            {isAdmin && (
              <div className="flex justify-end">
                <AsyncButton size="sm" onClick={onSaveMemo}>
                  <Save className="size-3.5" />
                  {t('common.save')}
                </AsyncButton>
              </div>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
