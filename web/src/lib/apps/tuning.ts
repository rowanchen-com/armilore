import type { TunePreset } from './types';

type Values = TunePreset['values'];

// Only arithmetic on measured resources and preceding numeric fields. Catalog
// values never become executable expressions or additional config directives.
export function recommend(
  preset: TunePreset,
  scenario: string,
  memoryMB: number,
  cores: number,
  fields: ReadonlySet<string>,
): Values {
  const values = new Map(Object.entries(preset.values));
  function merge(items: Values) {
    for (const [name, value] of Object.entries(items)) values.set(name, value);
  }
  for (const tier of preset.tiers ?? []) if (memoryMB >= tier.min_mb) merge(tier.values);
  const selected = preset.scenarios?.find((s) => s.id === scenario) ?? preset.scenarios?.[0];
  if (selected) merge(selected.values);

  const number = (ref: number | string) =>
    typeof ref === 'number' ? ref : Number(values.get(ref));
  for (const rule of preset.scale ?? []) {
    const base = !rule.from ? memoryMB : rule.from === 'cores' ? cores : number(rule.from);
    const step = rule.step ?? 1;
    const units = (base * (rule.factor ?? 1)) / number(rule.divide ?? 1) / step;
    const rounded = (rule.ceil ? Math.ceil(units) : Math.floor(units)) * step;
    const n = Math.min(
      number(rule.max ?? Number.MAX_SAFE_INTEGER),
      Math.max(rule.min ?? 0, rounded),
    );
    if (!Number.isFinite(n)) continue;
    values.set(rule.key, String(n) + (rule.suffix ?? ''));
  }
  return Object.fromEntries([...values].filter(([key]) => fields.has(key)));
}
