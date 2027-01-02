import { useCallback, useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { AsyncButton } from '@/components/common/async-button';
import { Input } from '@/components/ui/input';
import { api } from '@/lib/api';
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
  const [name, setName] = useState('');
  const readPresets = useCallback(async (read: PollFetcher) => {
    setAll(await read<Preset[]>('/websites/presets'));
  }, []);
  const { loadError, refresh, loading } = usePolling(readPresets, {
    trackProgress: false,
    pollMs: 0,
    delayMs: 0,
  });
  const choices = all.filter(
    (item) =>
      item.kind === 'all' || (item.kind === kind && (onEdit || !item.id.startsWith('custom:'))),
  );
  const current = labels.get(value);
  const snippet = choices.find((item) => item.id === value)?.snippet;
  const saved = choices.find((p) => p.id.startsWith('custom:') && p.snippet === content);
  const existing = choices.some((p) => p.id === 'custom:' + name.trim());
  async function save(remove = false) {
    await api.put('/websites/presets', {
      kind,
      name: name.trim(),
      snippet: remove ? '' : content || snippet,
    });
    if (remove) setName('');
    await refresh();
  }
  return (
    <div className="min-w-0 space-y-1.5">
      <Label htmlFor={id} className="text-sm font-medium text-subtle-foreground">
        {label}
      </Label>
      <NativeSelect
        id={id}
        value={saved?.id ?? value}
        disabled={!choices.length}
        onChange={(e) => {
          const user = choices.find((p) => p.id === e.target.value && p.id.startsWith('custom:'));
          onChange(user ? 'none' : e.target.value);
          setName(user?.name ?? '');
          onEdit?.(user?.snippet ?? '');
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
          <div className="flex items-center gap-2">
            <Input
              placeholder={t('common.name')}
              aria-label={t('wb.rewritePreset')}
              value={name}
              maxLength={64}
              onChange={(event) => setName(event.target.value)}
            />
            <AsyncButton
              type="button"
              size="sm"
              variant="outline"
              disabled={!name.trim() || !(content || snippet)}
              confirm={existing ? { title: t('common.save') + ' · ' + name } : undefined}
              onClick={() => save()}
            >
              {t('common.save')}
            </AsyncButton>
            {existing && (
              <AsyncButton
                type="button"
                size="sm"
                variant="ghost"
                confirm={{ title: t('common.delete') + ' · ' + name, destructive: true }}
                onClick={() => save(true)}
              >
                {t('common.delete')}
              </AsyncButton>
            )}
          </div>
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
