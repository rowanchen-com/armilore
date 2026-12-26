import { useEffect, useState } from 'react';
import { ArrowsClockwise as RefreshCw } from '@phosphor-icons/react';

import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import type { Website } from './types';

export function SiteLogsDialog({ site, onClose }: { site: Website; onClose: () => void }) {
  const { t } = useI18n();
  const [kind, setKind] = useState('access');
  const [filter, setFilter] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [result, setResult] = useState<{ kind: string; lines: string[]; error?: string }>();

  useEffect(() => {
    let active = true;
    api
      .get<{ lines: string[] }>('/websites/' + site.id + '/logs/' + kind, true)
      .then(({ lines }) => {
        if (active) setResult({ kind, lines });
      })
      .catch((err: unknown) => {
        if (active) setResult({ kind, lines: [], error: errorMessage(err) });
      });
    return () => {
      active = false;
    };
  }, [site.id, kind, refresh]);

  const current = result?.kind === kind ? result : undefined;
  const lines = current?.lines
    .filter((line) => line.toLowerCase().includes(filter.toLowerCase()))
    .reverse();

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-w-5xl">
        <DialogHeader>
          <DialogTitle>
            {t('web.logs')} · {site.primary_domain}
          </DialogTitle>
        </DialogHeader>
        <div className="flex flex-wrap items-center gap-2">
          <Tabs value={kind} onValueChange={setKind}>
            <TabsList>
              <TabsTrigger value="access">{t('web.accessLog')}</TabsTrigger>
              <TabsTrigger value="error">{t('web.errorLog')}</TabsTrigger>
            </TabsList>
          </Tabs>
          <Input
            type="search"
            className="max-w-xs"
            placeholder={t('web.logFilter')}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          <Button variant="outline" onClick={() => setRefresh((n) => n + 1)}>
            <RefreshCw weight="regular" />
            {t('common.refresh')}
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">{t('web.logHint')}</p>
        <pre className="max-h-[58vh] min-h-40 overflow-auto rounded-lg bg-zinc-950 p-4 font-mono text-xs leading-5 break-all whitespace-pre-wrap text-zinc-100">
          {current ? current.error || lines?.join('\n') || t('common.empty') : t('common.loading')}
        </pre>
      </DialogContent>
    </Dialog>
  );
}
