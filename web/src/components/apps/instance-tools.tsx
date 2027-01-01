import { useState, type SubmitEvent } from 'react';
import { ArrowLeft, CaretRight as ChevronRight } from '@phosphor-icons/react';

import { ManifestFields } from '@/components/apps/manifest-fields';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { useI18n } from '@/hooks/use-i18n';
import { useConfirm } from '@/hooks/use-confirm';
import { buildInitialFieldValues, pickLocalized } from '@/lib/apps/fields';
import { type AppAction, type AppPackage, type InstalledAppInstance } from '@/lib/apps/types';
import { cn } from '@/lib/utils';

interface InstanceToolsProps {
  pkg: AppPackage;
  toolActions: AppAction[];
  selectedAction: AppAction | null;
  instance: InstalledAppInstance;
  runningActionId: string | null;
  busy: boolean;
  isAdmin: boolean;
  onActionClick: (act: AppAction) => void;
  onClearSelection: () => void;
  onRun: (action: AppAction, params: Record<string, string>) => Promise<void>;
}

export function InstanceTools({
  pkg,
  toolActions,
  selectedAction,
  instance,
  runningActionId,
  busy,
  isAdmin,
  onActionClick,
  onClearSelection,
  onRun,
}: InstanceToolsProps) {
  const { locale, t } = useI18n();
  const confirm = useConfirm();
  const [formValues, setValues] = useState<Record<string, string>>(() => {
    if (!selectedAction) return {};
    return buildInitialFieldValues(pkg, selectedAction);
  });
  const [formError, setError] = useState('');
  const fields = selectedAction?.fields ?? [];
  const canSubmit = isAdmin && !busy;

  async function submit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!selectedAction || !canSubmit) return;
    const params = Object.fromEntries(fields.map(({ key }) => [key, formValues[key] ?? '']));
    const missing = fields.filter((field) => field.required && !params[field.key].trim());
    if (missing.length) {
      setError(
        t('apps.requiredFields', {
          fields: missing.map((f) => pickLocalized(f.label, locale, f.key)).join(', '),
        }),
      );
      return;
    }
    if (selectedAction.destructive) {
      const label = pickLocalized(selectedAction.label, locale, selectedAction.id);
      const resource = selectedAction.resource && params[selectedAction.resource];
      const accepted = await confirm({
        title: t('apps.confirmTitle', { action: label, app: instance.name }),
        description: [params.database, params.user, resource, t('apps.confirmDestructive')]
          .filter(Boolean)
          .join('\n\n'),
        confirmText: label,
        destructive: true,
      });
      if (!accepted) return;
    }
    await onRun(selectedAction, params);
  }

  return selectedAction ? (
    <form onSubmit={(e) => void submit(e)} noValidate className="space-y-4">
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
        fields={fields}
        values={formValues}
        onChange={(key, value) => {
          setValues((prev) => ({ ...prev, [key]: value }));
          setError('');
        }}
        disabled={busy}
      />
      {formError && (
        <Alert variant="destructive">
          <AlertDescription>{formError}</AlertDescription>
        </Alert>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" disabled={busy} onClick={onClearSelection}>
          {t('common.cancel')}
        </Button>
        <Button
          type="submit"
          variant={selectedAction.destructive ? 'destructive' : 'default'}
          disabled={!canSubmit}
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
  );
}
