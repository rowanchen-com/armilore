import { Plus, X } from '@phosphor-icons/react';
import { useId, useLayoutEffect, useRef, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useI18n } from '@/hooks/use-i18n';

import type { MessageKey } from '@/lib/i18n';

interface DomainRowsProps {
  label: string;
  values: string[];
  onChange: (values: string[]) => void;
  editLines?: (values: string[]) => void;
  lineValues?: string[];
  commitLine?: (index: number, value: string) => boolean;
  rowExtras?: (index: number) => ReactNode;
  rowHint?: (index: number) => ReactNode;
  removeRow?: (index: number) => void;
  issues: (MessageKey | undefined)[];
  issueParams?: Record<string, string | number>;
  limit?: number;
  limitMessage?: string;
  fixedPrimary?: boolean;
  placeholder?: string;
  autoFocus?: boolean;
  required?: boolean;
  maxLength?: number;
}

export function DomainRows({
  label,
  values,
  onChange,
  editLines,
  lineValues = values,
  commitLine,
  rowExtras,
  rowHint,
  removeRow,
  issues,
  issueParams,
  limit = Infinity,
  fixedPrimary,
  limitMessage,
  placeholder = 'example.com',
  autoFocus,
  required,
  maxLength,
}: DomainRowsProps) {
  const { t } = useI18n();
  const id = useId();
  const inputs = useRef<(HTMLInputElement | null)[]>([]);
  const nextFocus = useRef<number | null>(null);
  const full = values.length >= limit;
  const addButton = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (nextFocus.current === null) return;
    (inputs.current[nextFocus.current] ?? addButton.current)?.focus();
    nextFocus.current = null;
  }, [values.length]);

  function add() {
    if (full) return;
    nextFocus.current = values.length;
    onChange([...values, '']);
  }

  function remove(index: number) {
    nextFocus.current = Math.min(index, values.length - 2);
    if (removeRow) removeRow(index);
    else onChange(values.filter((_, i) => i !== index));
  }

  return (
    <div className="min-w-0 space-y-1.5">
      {!fixedPrimary && (
        <div className="flex items-center justify-between gap-2">
          <Label htmlFor={id + '-0'}>{label}</Label>
          {editLines && (
            <Button
              size="xs"
              variant="link"
              type="button"
              className="h-auto p-0"
              onClick={() => editLines(lineValues)}
            >
              {t('web.batchDomains')}
            </Button>
          )}
        </div>
      )}
      <div className="grid min-w-0 gap-2">
        {values.map((value, index) => {
          const field = id + '-' + index;
          const error = issues[index];
          const first = index === 0;
          return (
            <div key={field} className="min-w-0 space-y-1">
              <div className="@container flex min-w-0 flex-wrap items-center gap-2">
                {first && fixedPrimary ? (
                  <div className="min-w-0 flex-1 text-sm font-medium wrap-anywhere">
                    {value || '—'}
                  </div>
                ) : (
                  <Input
                    className="min-w-0 flex-1"
                    ref={(node) => {
                      inputs.current[index] = node;
                    }}
                    id={field}
                    autoFocus={first && autoFocus}
                    required={first && required}
                    maxLength={first ? maxLength : undefined}
                    autoComplete="off"
                    autoCapitalize="none"
                    inputMode="url"
                    spellCheck={false}
                    value={value}
                    aria-label={first ? undefined : t('web.aliases') + ' ' + index}
                    placeholder={
                      first ? placeholder : index === 1 ? 'www.example.com' : 'blog.example.com'
                    }
                    aria-invalid={!!error}
                    aria-describedby={error ? field + '-error' : undefined}
                    onBlur={() => commitLine?.(index, value)}
                    onPaste={
                      editLines &&
                      ((event) => {
                        const lines = event.clipboardData
                          .getData('text')
                          .trim()
                          .split(/\r\n?|\n/);
                        const { selectionStart, selectionEnd } = event.currentTarget;
                        const replace =
                          !value.trim() || (selectionStart === 0 && selectionEnd === value.length);
                        if (lines.length < 2) {
                          if (replace && commitLine?.(index, lines[0])) event.preventDefault();
                          return;
                        }
                        event.preventDefault();
                        const draft = [...lineValues];
                        draft.splice(
                          replace ? index : index + 1,
                          replace ? 1 : 0,
                          lines.join('\n'),
                        );
                        editLines(draft);
                      })
                    }
                    onChange={(event) =>
                      onChange(values.map((item, i) => (i === index ? event.target.value : item)))
                    }
                  />
                )}
                {rowExtras?.(index)}
                {first ? (
                  <Button
                    ref={addButton}
                    type="button"
                    size="icon"
                    variant="outline"
                    disabled={full}
                    aria-label={
                      fixedPrimary ? t('web.addDomain') + ' · ' + value : t('web.addDomain')
                    }
                    title={full ? limitMessage : t('web.addDomain')}
                    onClick={add}
                  >
                    <Plus weight="bold" />
                  </Button>
                ) : (
                  <Button
                    type="button"
                    size="icon"
                    variant="outline"
                    className="text-muted-foreground hover:text-destructive"
                    aria-label={
                      t('common.delete') + ' · ' + (value || t('web.aliases') + ' ' + index)
                    }
                    title={t('common.delete')}
                    onClick={() => remove(index)}
                  >
                    <X />
                  </Button>
                )}
              </div>
              {!error && rowHint?.(index)}
              {error && (
                <p id={field + '-error'} className="text-xs wrap-anywhere text-destructive">
                  {t(error, issueParams)}
                </p>
              )}
            </div>
          );
        })}
      </div>
      {full && limitMessage && (
        <p role="status" className="text-xs text-muted-foreground">
          {limitMessage}
        </p>
      )}
    </div>
  );
}
