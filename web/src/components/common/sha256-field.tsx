import { useId } from 'react';
import { toast } from 'sonner';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useI18n } from '@/hooks/use-i18n';
import { expectedSha256 } from '@/lib/files/checksum';

export function Sha256Field({
  value,
  onChange,
}: {
  value: string;
  onChange: (text: string) => void;
}) {
  const id = useId();
  const { t } = useI18n();
  const invalid = expectedSha256(value) === null;
  return (
    <div className="min-w-0 space-y-1.5">
      <Label htmlFor={id}>{t('fs.fetchHash')}</Label>
      <Input
        id={id}
        className="font-mono"
        autoComplete="off"
        spellCheck={false}
        value={value}
        onPaste={(e) => {
          const raw = e.clipboardData.getData('text');
          if (/[\r\n]/.test(raw.trim())) {
            e.preventDefault();
            toast.error(t('fs.oneDigest'));
          }
        }}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={invalid}
        aria-describedby={invalid ? id + '-error' : undefined}
      />
      {invalid && (
        <p id={id + '-error'} role="alert" className="text-sm text-destructive">
          {t('fs.fetchHashError')}
        </p>
      )}
    </div>
  );
}
