import { pickLocalized } from '@/lib/apps/fields';
import { type WorkbenchProfile } from '@/lib/apps/types';

export type WorkbenchTab =
  | FastcgiTab
  | 'status'
  | 'readme'
  | 'tools'
  | 'logs'
  | 'backups'
  | 'modules'
  | 'https-guard';

export type FastcgiTab =
  | 'tune'
  | 'functions'
  | 'uploads'
  | 'timeouts'
  | 'pool'
  | 'fpm-status'
  | 'slow-log'
  | 'extensions'
  | 'container'
  | 'config';

interface TuneFieldDef {
  key: string;
  directive?: string;
  label: string;
  type: 'text' | 'select' | 'textarea' | 'password';
  placeholder?: string;
  options?: { label: string; value: string }[];
}

export interface TuneGroupDef {
  id: string;
  label: string;
  fields: TuneFieldDef[];
}

export const SERVICE_ACTION_IDS = [
  'start',
  'test',
  'reload',
  'restart',
  'stop',
  'rebuild',
] as const;

export function getTuneSchema(
  profile: WorkbenchProfile | null,
  locale: string,
  fallback: string,
): TuneGroupDef[] {
  const remaining = new Map(profile?.tune_fields?.map((f) => [f.key, f]));
  const groups: TuneGroupDef[] = [];
  for (const group of profile?.tuning_form?.groups ?? []) {
    const fields: TuneFieldDef[] = [];
    for (const field of group.fields) {
      const directive = remaining.get(field.key)?.directive;
      if (!remaining.delete(field.key)) continue;
      fields.push({
        key: field.key,
        directive,
        label: pickLocalized(field.label, locale, field.key),
        type: field.type ?? 'text',
        placeholder: field.placeholder,
        options: field.options?.map((opt) => ({
          value: opt.value,
          label: pickLocalized(opt.label, locale, opt.value),
        })),
      });
    }
    if (fields.length)
      groups.push({ id: group.id, label: pickLocalized(group.label, locale, group.id), fields });
  }
  if (remaining.size)
    groups.push({
      id: 'declared',
      label: fallback,
      fields: [...remaining.values()].map((f) => ({
        key: f.key,
        directive: f.directive,
        label: f.label || f.directive || f.key,
        type: 'text',
        placeholder: f.default_value || f.hint || '',
      })),
    });
  return groups;
}
