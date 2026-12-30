import { useMemo } from 'react';
import { TextDiff } from '@/components/common/text-diff';
import { useI18n } from '@/hooks/use-i18n';
import { detectEndings, endingLabel } from './line-endings';

export function FileDiff({ original, modified }: { original: string; modified: string }) {
  const { t } = useI18n();
  const [before, after, onlyEndings] = useMemo(
    () =>
      [
        endingLabel(detectEndings(original)),
        endingLabel(detectEndings(modified)),
        original !== modified &&
          original.replaceAll('\r\n', '\n') === modified.replaceAll('\r\n', '\n'),
      ] as const,
    [original, modified],
  );
  return (
    <div className="min-h-0 space-y-2">
      <div className="flex gap-3 text-xs text-muted-foreground">
        <span>{t('fs.lineEndings')}</span>
        <span className="font-mono">− {before === 'mixed' ? t('fs.mixedEol') : before}</span>
        <span className="font-mono">+ {after === 'mixed' ? t('fs.mixedEol') : after}</span>
      </div>
      {onlyEndings ? (
        <p className="rounded-md border bg-muted/30 px-4 py-8 text-center text-sm">
          {t('fs.onlyEol')}
        </p>
      ) : (
        <TextDiff original={original} modified={modified} />
      )}
    </div>
  );
}
