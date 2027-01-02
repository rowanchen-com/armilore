import { ArrowRight, WarningCircle } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { useI18n } from '@/hooks/use-i18n';
import { formatBytes, formatTimestamp } from '@/lib/format';
import type { Decision, useTransferPlan } from './use-transfer-plan';

type Props = { plan: ReturnType<typeof useTransferPlan>; single: boolean; disabled: boolean };

export function TransferConflicts({ plan, single, disabled }: Props) {
  const { t } = useI18n();
  const rows = Array.from(plan.conflicts.values());
  const replaceable = rows.filter((item) => item.replaceable);
  return (
    <fieldset disabled={disabled} className="min-w-0 rounded-md border">
      <legend className="sr-only">{t('fs.conflict', { count: rows.length })}</legend>
      <div className="flex flex-wrap items-center gap-2 border-b bg-muted/40 px-3 py-2">
        <WarningCircle className="size-4 shrink-0 text-amber-700 dark:text-amber-400" />
        <span className="mr-auto">{t('fs.conflict', { count: rows.length })}</span>
        {rows.length > 1 && (
          <div className="flex flex-wrap items-center gap-1">
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => plan.choose(rows, 'keep')}
            >
              {t('fs.keepAll')}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => plan.choose(rows, 'skip')}
            >
              {t('fs.skip')}
            </Button>
            {replaceable.length > 0 && (
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => plan.choose(replaceable, 'replace')}
              >
                {t('fs.queueReplaceAll', { count: replaceable.length })}
              </Button>
            )}
          </div>
        )}
      </div>
      <ul className="max-h-[35dvh] divide-y overflow-y-auto overscroll-contain px-3">
        {rows.map((item) => {
          const { row, mode, existing, name } = item;
          const problem = plan.problems.get(row.path);
          return (
            <li key={row.path} className="space-y-1.5 py-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 flex-[1_1_12rem] break-all font-medium" title={row.path}>
                  {row.name}
                </span>
                {single && !item.replaceable ? (
                  <span className="text-xs text-muted-foreground">{t('fs.keepBoth')}</span>
                ) : (
                  <NativeSelect
                    wrapperClassName="max-w-full w-auto"
                    size="sm"
                    value={mode}
                    aria-label={row.name}
                    onChange={(event) => plan.choose([item], event.target.value as Decision)}
                  >
                    <NativeSelectOption value="keep">{t('fs.keepBoth')}</NativeSelectOption>
                    {!single && (
                      <NativeSelectOption value="rename">{t('fs.rename')}</NativeSelectOption>
                    )}
                    {!single && (
                      <NativeSelectOption value="skip">{t('fs.skip')}</NativeSelectOption>
                    )}
                    {item.replaceable && (
                      <NativeSelectOption value="replace">{t('fs.replace')}</NativeSelectOption>
                    )}
                  </NativeSelect>
                )}
              </div>
              {existing && !existing.is_dir && !row.is_dir && (
                <div className="space-y-0.5 text-xs text-muted-foreground tabular-nums">
                  <p>
                    {t('fs.transferIncoming', {
                      size: formatBytes(row.size),
                      time: formatTimestamp(row.modified),
                    })}
                  </p>
                  <p>
                    {t('fs.queueExisting', {
                      size: formatBytes(existing.size),
                      time: formatTimestamp(existing.modified),
                    })}
                  </p>
                </div>
              )}
              {existing?.is_dir && (
                <p className="text-xs text-muted-foreground">{t('fs.uploadDirectory')}</p>
              )}
              {mode === 'rename' ? (
                <Input
                  value={name}
                  aria-label={t('fs.rename') + ' · ' + row.name}
                  aria-invalid={!!problem}
                  onChange={(event) => plan.choose([item], 'rename', event.target.value)}
                  className="h-8 font-mono"
                />
              ) : (
                mode !== 'skip' && (
                  <div className="flex min-w-0 items-start gap-2 text-xs">
                    <ArrowRight className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 break-all font-mono">{name}</span>
                    {mode === 'replace' && (
                      <span className="shrink-0 text-destructive">{t('fs.replace')}</span>
                    )}
                  </div>
                )
              )}
              {problem && (
                <p role="alert" className="break-all text-xs text-destructive">
                  {problem}
                </p>
              )}
            </li>
          );
        })}
      </ul>
    </fieldset>
  );
}
