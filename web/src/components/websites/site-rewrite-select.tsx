import { useCallback, useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { useI18n } from '@/hooks/use-i18n';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import type { MessageKey } from '@/lib/i18n';

interface Preset {
  id: string;
  name: string;
  kind: string;
  snippet: string;
}

interface Props {
  kind: string;
  value: string;
  label: string;
  onChange: (id: string) => void;
  content?: string;
  onEdit?: (content: string) => void;
}

const labels = new Map<string, MessageKey>([
  ['none', 'web.normal'],
  ['spa', 'web.spa'],
  ['front', 'web.front'],
]);

export function SiteRewriteSelect({ kind, value, label, onChange, content, onEdit }: Props) {
  const id = useId();
  const { t } = useI18n();
  const [all, setAll] = useState<Preset[]>([]);
  const readPresets = useCallback(async (read: PollFetcher) => {
    setAll(await read<Preset[]>('/websites/presets'));
  }, []);
  const { loadError, refresh, loading } = usePolling(readPresets, {
    trackProgress: false,
    pollMs: 0,
    delayMs: 0,
  });
  const choices = all.filter((item) => item.kind === 'all' || item.kind === kind);
  const current = labels.get(value);
  const snippet = choices.find((item) => item.id === value)?.snippet;
  return (
    <div className="min-w-0 space-y-1.5">
      <Label htmlFor={id} className="text-sm font-medium text-subtle-foreground">
        {label}
      </Label>
      <NativeSelect
        id={id}
        value={value}
        disabled={!choices.length}
        onChange={(e) => {
          onChange(e.target.value);
          onEdit?.('');
        }}
      >
        {!choices.some((item) => item.id === value) && (
          <NativeSelectOption value={value}>{current ? t(current) : value}</NativeSelectOption>
        )}
        {choices.map((item) => {
          const key = labels.get(item.id);
          return (
            <NativeSelectOption key={item.id} value={item.id}>
              {key ? t(key) : item.name}
            </NativeSelectOption>
          );
        })}
      </NativeSelect>
      {onEdit && (snippet || content) && (
        <>
          <textarea
            id={id + '-snippet'}
            className="min-h-52 w-full resize-y rounded-md border border-input bg-card p-3 font-mono text-sm"
            aria-label={t('web.rewrite')}
            spellCheck={false}
            value={content || snippet || ''}
            onChange={(e) => onEdit(e.target.value === snippet ? '' : e.target.value)}
          />
          {!!content && (
            <Button variant="link" size="sm" onClick={() => onEdit('')}>
              {t('web.pageReset')}
            </Button>
          )}
        </>
      )}
      {loadError && (
        <p className="text-xs text-destructive">
          {loadError}{' '}
          <Button type="button" size="sm" variant="link" onClick={refresh} disabled={loading}>
            {t('common.refresh')}
          </Button>
        </p>
      )}
    </div>
  );
}
