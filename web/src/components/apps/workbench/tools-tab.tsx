import { useId, type SubmitEvent } from 'react';
import { ArrowLeft, CaretRight as ChevronRight } from '@phosphor-icons/react';

import { ManifestFields } from '@/components/apps/manifest-fields';
import { CopyButton } from '@/components/copy-button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { useI18n } from '@/hooks/use-i18n';
import { pickLocalized, type AppAction, type AppPackage } from '@/lib/app-catalog';
import { cn } from '@/lib/utils';

interface WorkbenchToolsTabProps {
  pkg: AppPackage;
  toolActions: AppAction[];
  selectedAction: AppAction | null;
  formValues: Record<string, string>;
  formError: string;
  runningActionId: string | null;
  busy: boolean;
  isAdmin: boolean;
  inlineOutput: string;
  onActionClick: (act: AppAction) => void;
  onClearSelection: () => void;
  onFormChange: (key: string, value: string) => void;
  onFormSubmit: (e: SubmitEvent<HTMLFormElement>) => void;
}

export function WorkbenchToolsTab({
  pkg,
  toolActions,
  selectedAction,
  formValues,
  formError,
  runningActionId,
  busy,
  isAdmin,
  inlineOutput,
  onActionClick,
  onClearSelection,
  onFormChange,
  onFormSubmit,
}: WorkbenchToolsTabProps) {
  const { locale, t } = useI18n();
  const subFormId = useId();

  return (
    <>
      {selectedAction ? (
        <form id={subFormId} onSubmit={onFormSubmit} noValidate className="space-y-4">
          <div className="flex items-center gap-2 border-b border-border pb-3">
            <Button
              type="button"
              variant="ghost"
              size="default"
              disabled={busy}
              onClick={onClearSelection}
            >
              <ArrowLeft weight="regular" className="size-3.5" />
              {t('apps.back')}
            </Button>
            <span className="text-sm font-semibold text-foreground">
              {pickLocalized(selectedAction.label, locale, selectedAction.id)}
            </span>
          </div>
          <ManifestFields
            app={pkg}
            fields={selectedAction.fields ?? []}
            values={formValues}
            onChange={onFormChange}
            disabled={busy}
          />
          {formError && (
            <Alert variant="destructive">
              <AlertDescription>{formError}</AlertDescription>
            </Alert>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClearSelection}>
              {t('common.cancel')}
            </Button>
            <Button
              type="submit"
              variant={selectedAction.destructive ? 'destructive' : 'default'}
              disabled={!isAdmin || busy}
            >
              {busy && <Spinner />}
              {t('apps.actionRun')}
            </Button>
          </div>
        </form>
      ) : (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {toolActions.map((act) => (
            <button
              key={act.id}
              type="button"
              disabled={!isAdmin || busy}
              onClick={() => onActionClick(act)}
              className={cn(
                'flex cursor-pointer items-center justify-between rounded-[8px] border border-border bg-card px-3.5 py-2.5 text-left text-sm font-medium text-foreground transition-colors hover:border-primary/45 hover:bg-muted/40 disabled:pointer-events-none disabled:opacity-50',
                act.destructive && 'text-destructive hover:border-destructive/45',
              )}
            >
              <span className="truncate">{pickLocalized(act.label, locale, act.id)}</span>
              {runningActionId === act.id ? (
                <Spinner className="size-3.5 shrink-0" />
              ) : (
                <ChevronRight weight="bold" className="size-3.5 shrink-0 text-muted-foreground" />
              )}
            </button>
          ))}
        </div>
      )}
      {inlineOutput && (
        <div className="space-y-1.5 pt-2">
          <div className="flex items-center justify-between text-sm text-muted-foreground">
            <span>{t('apps.output')}</span>
            <CopyButton text={inlineOutput} variant="ghost" size="icon-xs" />
          </div>
          <pre className="max-h-[260px] overflow-auto rounded-[8px] border border-border bg-muted p-3 font-mono text-sm leading-relaxed whitespace-pre-wrap text-foreground">
            {inlineOutput}
          </pre>
        </div>
      )}
    </>
  );
}
