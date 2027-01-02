import { useI18n } from '@/hooks/use-i18n';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

type Rule = [number, number];
const directive = /^[ \t]*save(?:[ \t]+(.*))?$/i;

// Redis accepts a packed "save s n s n" line, repeated lines, and save "" to reset.
function read(lines: string[]) {
  const rows: Rule[] = [];
  for (const line of lines) {
    const match = directive.exec(line);
    if (!match) continue;
    const args = match[1]?.trim();
    if (args === '""') {
      rows.length = 0;
      continue;
    }
    if (!args || !/^\d+(?:[ \t]+\d+)+$/.test(args)) return null;
    const numbers = args.split(/\s+/).map(Number);
    if (numbers.length % 2 || numbers.some((n) => !Number.isSafeInteger(n))) return null;
    for (let i = 0; i < numbers.length; i += 2) rows.push([numbers[i], numbers[i + 1]]);
  }
  return rows;
}

export function RdbRules({
  content,
  disabled,
  change,
}: {
  content: string;
  disabled: boolean;
  change: (text: string) => void;
}) {
  const { t } = useI18n();
  const lines = content.split(/\r?\n/);
  const rows = read(lines);
  if (!rows) return null;
  function update(values: Rule[]) {
    const anchor = lines.findIndex((l) => directive.test(l));
    const next = lines.filter((l) => !directive.test(l));
    next.splice(
      anchor < 0 ? 0 : anchor,
      0,
      ...(values.length ? values.map((row) => 'save ' + row.join(' ')) : ['save ""']),
    );
    change(next.join(content.includes('\r\n') ? '\r\n' : '\n'));
  }
  const labels = [t('sql.rdbSeconds'), t('sql.rdbWrites')];
  return (
    <fieldset disabled={disabled} className="space-y-2 rounded-lg border p-3 text-sm">
      <legend className="px-1 font-medium">RDB · save</legend>
      {rows.map((row, i) => (
        <div key={i} className="flex items-end gap-2">
          {row.map((n, j) => (
            <label className="grid min-w-0 flex-1 gap-1" key={j}>
              {labels[j]}
              <Input
                type="number"
                value={n}
                min={j ? 0 : 1}
                max={2147483647}
                onChange={(e) => {
                  const v = e.target.valueAsNumber;
                  if (!Number.isInteger(v) || v < (j ? 0 : 1) || v > 2147483647) return;
                  const changed: Rule = [...row];
                  changed[j] = v;
                  update(rows.map((r, k) => (k === i ? changed : r)));
                }}
              />
            </label>
          ))}
          <Button variant="ghost" onClick={() => update(rows.filter((_, k) => k !== i))}>
            {t('common.delete')}
          </Button>
        </div>
      ))}
      <Button
        size="sm"
        variant="outline"
        disabled={rows.length >= 32}
        onClick={() => update([...rows, [300, 100]])}
      >
        {t('common.create')}
      </Button>
      {!rows.length && <code className="ml-3">save ""</code>}
    </fieldset>
  );
}
