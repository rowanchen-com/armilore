import { useId } from 'react';

import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useI18n } from '@/hooks/use-i18n';

interface PemFields {
  cert: string;
  privateKey: string;
  onCert: (value: string) => void;
  onKey: (value: string) => void;
}

export function CertificatePemFields({ cert, privateKey, onCert, onKey }: PemFields) {
  const { t } = useI18n();
  const id = useId();
  return (
    <>
      {(
        [
          ['cert', t('web.certPem'), 'CERTIFICATE', cert, onCert],
          ['key', t('web.keyPem'), 'PRIVATE KEY', privateKey, onKey],
        ] as const
      ).map(([name, label, type, content, onChange]) => (
        <div key={name} className="space-y-1.5">
          <Label htmlFor={id + name}>{label}</Label>
          <Textarea
            id={id + name}
            value={content}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            onChange={(e) => onChange(e.target.value)}
            placeholder={'-----BEGIN ' + type + '-----'}
            className="max-h-40 font-mono text-xs"
          />
        </div>
      ))}
    </>
  );
}
