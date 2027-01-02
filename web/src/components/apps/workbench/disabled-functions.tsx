import { useState } from 'react';
import { ArrowCounterClockwise, Plus, X } from '@phosphor-icons/react';
import { SearchField } from '@/components/common/search-field';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useI18n } from '@/hooks/use-i18n';
import { splitSelection } from '@/lib/apps/extensions';
import { functionName, maxFunctionListLength, unquote } from './fpm-tuning';

const recommended = [
  'exec',
  'passthru',
  'shell_exec',
  'system',
  'proc_open',
  'popen',
  'pcntl_exec',
];

export function DisabledFunctions({
  value,
  disabled,
  onChange,
}: {
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const { t } = useI18n();
  const [query, setQuery] = useState('');
  const [draft, setDraft] = useState('');
  const names = splitSelection(unquote(value));
  const needle = query.trim().toLowerCase();
  const filtered = names
    .map((name, index) => ({ name, index }))
    .filter(({ name }) => name.toLowerCase().includes(needle));
  const additions = splitSelection(draft);
  const unique = new Set(names.map((name) => name.toLowerCase()));
  const valid = additions.every((name) => {
    const key = name.toLowerCase();
    if (!functionName.test(name) || unique.has(key)) return false;
    unique.add(key);
    return true;
  });
  const next = [...names, ...additions].join(',');
  const canAdd = additions.length > 0 && valid && next.length <= maxFunctionListLength;
  function replace(nextValue: string) {
    onChange(nextValue);
    setDraft('');
    setQuery('');
  }
  return (
    <div className="space-y-4">
      <form
        className="space-y-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (canAdd && !disabled) replace(next);
        }}
      >
        <Label htmlFor="fpm-function">disable_functions</Label>
        <div className="flex flex-wrap gap-2">
          <Input
            id="fpm-function"
            className="flex-1 basis-52 font-mono"
            autoComplete="off"
            spellCheck={false}
            disabled={disabled}
            value={draft}
            aria-invalid={!!draft && !canAdd}
            maxLength={maxFunctionListLength}
            placeholder="exec,shell_exec"
            onChange={(event) => setDraft(event.target.value)}
          />
          <Button type="submit" variant="outline" disabled={disabled || !canAdd}>
            <Plus />
            {t('apps.fpm.addFunction')}
          </Button>
        </div>
        {draft && !canAdd && (
          <p role="alert" className="text-sm text-destructive">
            {t('apps.fpm.invalidFunction')}
          </p>
        )}
      </form>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SearchField value={query} onChange={setQuery} label={t('apps.fpm.searchFunctions')} />
        <Button
          variant="outline"
          disabled={disabled || value === recommended.join(',')}
          onClick={() => replace(recommended.join(','))}
        >
          <ArrowCounterClockwise />
          {t('apps.fpm.restoreFunctions')}
        </Button>
      </div>
      <div className="flex flex-wrap gap-2 rounded-lg border p-3">
        {filtered.map(({ name, index }) => (
          <Badge
            key={name + ':' + index}
            variant="secondary"
            className="h-auto max-w-full gap-1 pr-1"
          >
            <code className="whitespace-normal wrap-anywhere">{name}</code>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              disabled={disabled}
              aria-label={t('common.delete') + ' ' + name}
              onClick={() => onChange(names.filter((_, position) => position !== index).join(','))}
            >
              <X className="size-3.5" />
            </Button>
          </Badge>
        ))}
        {!filtered.length && (
          <p className="text-sm text-muted-foreground">
            {t(query ? 'common.noResults' : 'common.empty')}
          </p>
        )}
      </div>
      <p className="text-sm text-muted-foreground">{t('apps.fpm.functionHint')}</p>
    </div>
  );
}
