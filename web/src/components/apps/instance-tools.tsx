import { useCallback, useState, type SubmitEvent } from 'react';
import { ArrowLeft, CaretRight as ChevronRight } from '@phosphor-icons/react';

import { canManageRecipe } from '@/lib/apps/instances';
import { ArchiveLinks } from './archive-links';
import { RecipeControl } from './recipe-control';
import { ManifestFields } from '@/components/apps/manifest-fields';
import { CopyButton } from '@/components/common/copy-button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { useI18n } from '@/hooks/use-i18n';
import { useConfirm } from '@/hooks/use-confirm';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { formatBytes, formatTimestamp } from '@/lib/format';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { buildInitialFieldValues, pickLocalized } from '@/lib/apps/fields';
import {
  type AppAction,
  type AppArchive,
  type AppPackage,
  type InstalledAppInstance,
} from '@/lib/apps/types';
import { cn } from '@/lib/utils';

interface InstanceToolsProps {
  pkg: AppPackage;
  toolActions: AppAction[];
  selectedAction: AppAction | null;
  instance: InstalledAppInstance;
  runningActionId: string | null;
  busy: boolean;
  isAdmin: boolean;
  inlineOutput: string;
  onActionClick: (act: AppAction) => void;
  onClearSelection: () => void;
  onUpdated: () => Promise<void>;
  onRun: (action: AppAction, params: Record<string, string>, revision?: string) => Promise<void>;
}

export function InstanceTools({
  pkg,
  toolActions,
  selectedAction,
  instance,
  runningActionId,
  busy,
  isAdmin,
  inlineOutput,
  onActionClick,
  onClearSelection,
  onRun,
  onUpdated,
}: InstanceToolsProps) {
  const { locale, t } = useI18n();
  const confirm = useConfirm();
  const [formValues, setValues] = useState<Record<string, string>>(() => {
    if (!selectedAction) return {};
    return buildInitialFieldValues(pkg, selectedAction);
  });
  const [formError, setError] = useState('');
  const [archives, setArchives] = useState<AppArchive[]>([]);
  const [revision, select] = useState('');
  const fields = selectedAction?.fields ?? [];
  const archiveField = selectedAction?.id === 'restore' && fields.find((f) => f.key === 'archive');
  const needsArchive = !!archiveField;
  const selected = archives.find((row) => row.revision === revision);
  const load = useCallback(
    async (read: PollFetcher) => {
      if (needsArchive)
        setArchives(
          await read<AppArchive[]>('/apps/installed/' + instance.install_id + '/archives'),
        );
    },
    [needsArchive, instance.install_id],
  );
  const { loadError, loading, refresh } = usePolling(load, { delayMs: 0, pollMs: 0 });
  const canSubmit = isAdmin && !busy && (!archiveField || (!!selected && !loadError && !loading));

  async function submit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!selectedAction || !canSubmit) return;
    const params = Object.fromEntries(
      fields.map((field) => [
        field.key,
        field === archiveField ? (selected?.name ?? '') : (formValues[field.key] ?? ''),
      ]),
    );
    const missing = fields.filter((field) => field.required && !params[field.key].trim());
    if (missing.length) {
      setError(
        t('apps.requiredFields', {
          fields: missing.map((f) => pickLocalized(f.label, locale, f.key)).join(', '),
        }),
      );
      return;
    }
    if (selectedAction.destructive || archiveField) {
      const label = pickLocalized(selectedAction.label, locale, selectedAction.id);
      const resource = selectedAction.resource && params[selectedAction.resource];
      const accepted = await confirm({
        title: t('apps.confirmTitle', { action: label, app: instance.name }),
        description: [selected?.name, params.database, params.user, t('apps.confirmDestructive')]
          .filter(Boolean)
          .join('\n\n'),
        typeToConfirm: params.database || resource || (selected ? instance.name : undefined),
        confirmText: label,
        destructive: true,
      });
      if (!accepted) return;
    }
    await onRun(selectedAction, params, selected?.revision);
  }

  return (
    <>
      {selectedAction ? (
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
          {archiveField && (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-medium">{t('backups.fileName')}</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={busy || loading}
                  onClick={() => {
                    select('');
                    refresh();
                  }}
                >
                  {t('common.refresh')}
                </Button>
              </div>
              <NativeSelect
                wrapperClassName="w-full min-w-0"
                aria-label={t('backups.fileName')}
                value={selected?.revision ?? ''}
                disabled={busy || loading || !!loadError || !archives.length}
                onChange={(e) => {
                  select(e.target.value);
                  setError('');
                }}
              >
                <NativeSelectOption value="" disabled>
                  {t(loading ? 'common.loading' : archives.length ? 'bk.chooseFile' : 'bk.noFiles')}
                </NativeSelectOption>
                {archives.map((row) => (
                  <NativeSelectOption key={row.revision} value={row.revision}>
                    {formatTimestamp(row.modified)} · {formatBytes(row.size)} · {row.name}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
              {loadError && (
                <p className="text-sm text-destructive" role="alert">
                  {loadError}
                </p>
              )}
              {selected && <p className="break-all font-mono text-xs">{selected.name}</p>}
              {selected && !loadError && !loading && (
                <ArchiveLinks installId={instance.install_id} archive={selected} />
              )}
              <p className="text-sm text-muted-foreground">
                {pickLocalized(archiveField.hint, locale, t('bk.matchVersion'))}
              </p>
            </div>
          )}
          <ManifestFields
            app={pkg}
            fields={fields.filter((f) => f !== archiveField)}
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
      )}
      {!selectedAction && isAdmin && canManageRecipe(instance) && (
        <RecipeControl instance={instance} busy={busy} onUpdated={onUpdated} />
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
