import { ArrowsClockwise as RefreshCw, Trash as Trash2 } from '@phosphor-icons/react';

import { CopyButton } from '@/components/copy-button';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useI18n } from '@/hooks/use-i18n';

interface WorkbenchLogsTabProps {
  hasDeepProfile: boolean;
  logMode: 'error' | 'runtime';
  errorLog: string;
  runtimeLog: string;
  logLoading: boolean;
  isAdmin: boolean;
  onModeChange: (next: 'error' | 'runtime') => void;
  onRefresh: () => void;
  onClearErrorLog: () => void;
}

export function WorkbenchLogsTab({
  hasDeepProfile,
  logMode,
  errorLog,
  runtimeLog,
  logLoading,
  isAdmin,
  onModeChange,
  onRefresh,
  onClearErrorLog,
}: WorkbenchLogsTabProps) {
  const { t } = useI18n();

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Tabs
          value={logMode}
          onValueChange={(v) => onModeChange(v === 'runtime' ? 'runtime' : 'error')}
        >
          <TabsList>
            {hasDeepProfile && <TabsTrigger value="error">{t('apps.native.errorLog')}</TabsTrigger>}
            <TabsTrigger value="runtime">{t('apps.native.runtimeLog')}</TabsTrigger>
          </TabsList>
        </Tabs>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={logLoading}
            onClick={onRefresh}
          >
            {logLoading ? (
              <Spinner className="size-3" />
            ) : (
              <RefreshCw weight="regular" className="size-3" />
            )}
            {t('apps.refreshLogs')}
          </Button>
          {logMode === 'error' && hasDeepProfile && (
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={!isAdmin || !errorLog}
              onClick={onClearErrorLog}
            >
              <Trash2 className="size-3" />
              {t('apps.clearLogs')}
            </Button>
          )}
          <CopyButton
            text={(logMode === 'error' ? errorLog : runtimeLog) || ''}
            variant="outline"
            size="xs"
            showLabel
          />
        </div>
      </div>
      <pre className="max-h-[520px] min-h-[340px] overflow-auto rounded-[8px] border border-border bg-muted p-4 font-mono text-xs leading-relaxed whitespace-pre-wrap text-foreground">
        {logMode === 'error'
          ? errorLog || t('tasks.noOutput')
          : runtimeLog || (logLoading ? t('apps.actionRunning') : t('tasks.noOutput'))}
      </pre>
    </div>
  );
}
