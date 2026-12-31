import { useId, useRef } from 'react';
import { toast } from 'sonner';

import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useI18n } from '@/hooks/use-i18n';

interface PemFields {
  allowImport?: boolean;
  cert: string;
  privateKey: string;
  onCert: (value: string) => void;
  onKey: (value: string) => void;
}

export function CertificatePemFields({ cert, privateKey, onCert, onKey, allowImport }: PemFields) {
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
          <div className="flex items-center justify-between gap-2">
            <Label htmlFor={id + name}>{label}</Label>
            {allowImport && (
              <label className="-mx-1 cursor-pointer rounded px-1 text-xs text-(--link) ring-offset-2 hover:underline has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring">
                {t('cert.importFile')}
                <input
                  className="sr-only"
                  type="file"
                  aria-label={label + ' · ' + t('cert.importFile')}
                  accept=".pem,.crt,.cer,.key,.txt"
                  onChange={async (event) => {
                    const input = event.currentTarget;
                    const file = input.files?.[0];
                    input.value = '';
                    if (!file) return;
                    const version = ++versions.current[name];
                    try {
                      if (file.size > 1024 * 1024) throw new Error();
                      const text = await file.text();
                      if (input.isConnected && version === versions.current[name]) onChange(text);
                    } catch {
                      if (input.isConnected && version === versions.current[name])
                        toast.error(t('cert.fileFailed'));
                    }
                  }}
                />
              </label>
            )}
          </div>
          <Textarea
            id={id + name}
            value={content}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            onChange={(e) => {
              versions.current[name]++;
              onChange(e.target.value);
            }}
            placeholder={'-----BEGIN ' + type + '-----'}
            className="max-h-40 font-mono text-xs"
          />
        </div>
      ))}
    </>
  );
}
