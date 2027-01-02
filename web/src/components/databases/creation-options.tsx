import type { Options } from './creation-values';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { useI18n } from '@/hooks/use-i18n';

const collations: Record<string, string[]> = {
  utf8mb4: ['unicode_ci', 'general_ci', 'bin', '0900_ai_ci'],
  utf8: ['unicode_ci', 'general_ci', 'bin'],
  gbk: ['chinese_ci', 'bin'],
  latin1: ['swedish_ci', 'general_ci', 'bin'],
};
export function CreationOptions({
  mysql,
  value,
  onChange,
}: {
  mysql: boolean;
  value: Options;
  onChange: (options: Options) => void;
}) {
  const { t } = useI18n();
  const field = (key: keyof Options, label: string, options: string[]) => (
    <label className="grid min-w-0 content-start gap-1.5 font-medium">
      {label}
      <NativeSelect
        value={value[key]}
        onChange={(e) => {
          const v = e.target.value;
          onChange({
            ...value,
            [key]: v,
            ...(key === 'charset'
              ? { collation: '' }
              : key === 'encoding' && v !== 'UTF8'
                ? { template: 'template0' }
                : {}),
          });
        }}
      >
        {options.map((o) => (
          <NativeSelectOption value={o} key={o}>
            {o || '—'}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </label>
  );
  return mysql ? (
    <>
      {field('charset', t('sql.encoding'), Object.keys(collations))}
      {field('collation', t('sql.collation'), [
        '',
        ...collations[value.charset].map((s) => value.charset + '_' + s),
      ])}
    </>
  ) : (
    <>
      {field('encoding', t('sql.encoding'), ['UTF8', 'LATIN1', 'WIN1252'])}
      {field(
        'template',
        t('sql.template'),
        value.encoding === 'UTF8' ? ['template0', 'template1'] : ['template0'],
      )}
      <label className="grid min-w-0 content-start gap-1.5 font-medium">
        {t('sql.owner')}
        <Input
          autoComplete="off"
          maxLength={63}
          placeholder="CURRENT_USER"
          value={value.owner}
          onChange={(e) => onChange({ ...value, owner: e.target.value })}
        />
      </label>
    </>
  );
}
