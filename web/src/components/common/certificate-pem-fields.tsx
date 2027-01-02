import { useId, useRef } from 'react';
import { toast } from 'sonner';

import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useI18n } from '@/hooks/use-i18n';

interface PemFields {
  files?: boolean;
  cert: string;
  privateKey: string;
  onCert: (value: string) => void;
  onKey: (value: string) => void;
}

export function CertificatePemFields({ cert, privateKey, onCert, onKey, files }: PemFields) {
  const { t } = useI18n();
  const id = useId();
  const versions = useRef({ cert: 0, key: 0 });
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
          {files ? (
            <Input
              id={id + name}
              type="file"
              className="py-1 file:mr-3 file:cursor-pointer file:text-primary"
              accept={name === 'cert' ? '.pem,.crt,.cer,.txt' : '.pem,.key,.txt'}
              onChange={async (event) => {
                const input = event.currentTarget;
                const file = input.files?.[0];
                const version = ++versions.current[name];
                onChange('');
                if (!file) return;
                try {
                  if (!file.size || file.size > (name === 'cert' ? 256 : 64) * 1024)
                    throw new Error();
                  const text = await file.text();
                  if (input.isConnected && version === versions.current[name]) onChange(text);
                } catch {
                  if (input.isConnected && version === versions.current[name]) {
                    input.value = '';
                    toast.error(t('cert.fileFailed'));
                  }
                }
              }}
            />
          ) : (
            <Textarea
              id={id + name}
              value={content}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              onChange={(e) => onChange(e.target.value)}
              placeholder={'-----BEGIN ' + type + '-----'}
              className="max-h-48 font-mono text-xs"
            />
          )}
        </div>
      ))}
    </>
  );
}
