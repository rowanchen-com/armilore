import { useRef, useState } from 'react';
import { Plus, Trash } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { useI18n } from '@/hooks/use-i18n';

type Row = { id: number; name: string; soft: string; hard: string };

export function ContainerUlimits({ kinds }: { kinds: string[] }) {
  const { t } = useI18n();
  const next = useRef(0);
  const [rows, setRows] = useState<Row[]>([]);
  const free = kinds.filter((name) => !rows.some((row) => row.name === name));
  function patch(id: number, change: Partial<Row>) {
    setRows((current) => current.map((row) => (row.id === id ? { ...row, ...change } : row)));
  }
  return (
    <div className="grid min-w-0 gap-2">
      {rows.map((row) => {
        const soft = Number(row.soft),
          hard = Number(row.hard);
        const invalid = !!row.soft && !!row.hard && hard !== -1 && (soft === -1 || hard < soft);
        return (
          <div key={row.id} className="grid min-w-0 gap-1.5">
            <div className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_auto]">
              <label className="grid min-w-0 gap-1.5">
                ulimit
                <NativeSelect
                  name="limit.name"
                  value={row.name}
                  onChange={(e) => patch(row.id, { name: e.target.value })}
                >
                  {kinds.map((name) => (
                    <NativeSelectOption
                      key={name}
                      value={name}
                      disabled={name !== row.name && !free.includes(name)}
                    >
                      {name}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </label>
              {(['soft', 'hard'] as const).map((key) => (
                <label key={key} className="grid min-w-0 gap-1.5 max-sm:col-span-full">
                  {t(key === 'soft' ? 'containers.softLimit' : 'containers.hardLimit')}
                  <Input
                    type="number"
                    required={key === 'soft'}
                    min={-1}
                    max={Number.MAX_SAFE_INTEGER}
                    name={'limit.' + key}
                    value={row[key]}
                    placeholder={key === 'hard' ? row.soft : undefined}
                    aria-invalid={key === 'hard' && invalid}
                    ref={(element) =>
                      element?.setCustomValidity(
                        key === 'hard' && invalid ? t('containers.limitOrder') : '',
                      )
                    }
                    onChange={(e) => patch(row.id, { [key]: e.target.value })}
                  />
                </label>
              ))}
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="max-sm:col-start-2 max-sm:row-start-1"
                aria-label={t('common.delete') + ' ' + row.name}
                onClick={() => setRows(rows.filter((item) => item.id !== row.id))}
              >
                <Trash />
              </Button>
            </div>
            {invalid && (
              <span className="text-xs text-destructive" role="alert">
                {t('containers.limitOrder')}
              </span>
            )}
          </div>
        );
      })}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={!free.length}
          onClick={() =>
            setRows([...rows, { id: ++next.current, name: free[0], soft: '', hard: '' }])
          }
        >
          <Plus />
          ulimit
        </Button>
        {!!rows.length && (
          <span className="text-xs text-muted-foreground">{t('containers.limitHint')}</span>
        )}
      </div>
    </div>
  );
}
