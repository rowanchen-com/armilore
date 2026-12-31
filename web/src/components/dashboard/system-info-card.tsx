import { useState } from 'react';
import { Eye, EyeSlash as EyeOff, FloppyDisk as Save } from '@phosphor-icons/react';

import { AsyncButton } from '@/components/common/async-button';
import { CopyButton } from '@/components/common/copy-button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { useI18n } from '@/hooks/use-i18n';
import type { InfoTab, OverviewSnapshot } from './types';

export function SystemInfoCard({
  snap,
  isAdmin,
  memo,
  dirty = false,
  onMemoChange,
  onSaveMemo,
}: {
  snap?: OverviewSnapshot;
  isAdmin: boolean;
  memo: string;
  dirty?: boolean;
  onMemoChange: (next: string) => void;
  onSaveMemo: () => Promise<void>;
}) {
  const { t } = useI18n();
  const [infoTab, setInfoTab] = useState<InfoTab>('info');
  const [hideIp, setHideIp] = useState(false);

  const systemInfo: [label: string, value: string][] = [
    [t('dash.os'), snap ? `${snap.host.platform} ${snap.host.platform_version}`.trim() : '—'],
    [t('dash.kernel'), snap?.host.kernel_version || '—'],
    [t('dash.arch'), snap?.host.kernel_arch || '—'],
    [t('dash.ip'), hideIp ? '•••.•••.•••.•••' : snap?.host.ips?.[0] || '—'],
    [t('dash.procs'), snap ? String(snap.host.procs) : '—'],
  ];
  const hostSummary = `${snap?.host.hostname || ''} | ${snap?.host.platform || ''} | ${snap?.host.ips?.[0] || ''}`;

  return (
    <Card className="flex flex-1 flex-col">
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
              aria-label={t('dash.toggleIp')}
              title={t('dash.toggleIp')}
            >
              {hideIp ? <EyeOff /> : <Eye />}
            </Button>
            <CopyButton variant="ghost" size="icon-sm" text={hostSummary} />
          </div>
        )}
      </CardHeader>
      <CardContent className="flex flex-1 flex-col">
        {infoTab === 'info' ? (
          <dl className="divide-y divide-border/70 text-sm">
            {systemInfo.map(([label, value]) => (
              <div
                key={label}
                className="flex min-h-11 min-w-0 items-center justify-between gap-4 py-2 first:pt-0 last:pb-0"
              >
                <dt className="shrink-0 text-muted-foreground">{label}</dt>
                <dd
                  title={value}
                  className="min-w-0 truncate text-right font-medium text-foreground tabular-nums"
                >
                  {value}
                </dd>
              </div>
            ))}
          </dl>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col gap-3">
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
              onKeyDown={(e) => {
                if (isAdmin && dirty && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
                  e.preventDefault();
                  void onSaveMemo();
                }
              }}
              placeholder={t('dash.memoPlaceholder')}
              className="min-h-[210px] flex-1 resize-none"
            />
            {isAdmin && (
              <div className="flex justify-end">
                <AsyncButton size="sm" disabled={!dirty} onClick={onSaveMemo}>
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
