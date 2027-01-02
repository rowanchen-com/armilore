import { useEffect, useId, useState } from 'react';
import { AppDialog } from './app-dialog';
import type { StoreSyncSource } from './app-store-settings';
import { FormField } from '@/components/common/form-section';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { useConfirm } from '@/hooks/use-confirm';
import { useI18n } from '@/hooks/use-i18n';
import { errorMessage } from '@/lib/api';
import { expectedSha256 } from '@/lib/files/checksum';
import { checksum } from '@/lib/files/upload-chunks';

type Props = {
  locked: boolean;
  autoSync: boolean;
  onSync: (source: StoreSyncSource) => Promise<boolean>;
  onClose: () => void;
};

export function StoreImportDialog({ locked, autoSync, onSync, onClose }: Props) {
  const { t } = useI18n();
  const confirm = useConfirm();
  const id = useId();
  const [archive, setArchive] = useState<File>();
  const [expected, setExpected] = useState('');
  const [digest, setDigest] = useState('');
  const [invalidFormat, setInvalidFormat] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const valid = archive && archive.size > 0 && archive.size <= 32 * 1024 * 1024;
  const trusted = expectedSha256(expected);
  const mismatch = !!expected.trim() && (!trusted || (!!digest && digest !== trusted));
  const risk = autoSync ? [t('apps.importRisk'), t('apps.importAutoSync')] : [t('apps.importRisk')];

  useEffect(() => {
    if (!archive || !valid) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function verify(file: File) {
      const signature = new Uint8Array(await file.slice(0, 2).arrayBuffer());
      signal.throwIfAborted();
      if (signature[0] !== 0x1f || signature[1] !== 0x8b) {
        setInvalidFormat(true);
        return;
      }
      const value = await checksum(file, signal);
      if (!signal.aborted) setDigest(value);
    }
    void verify(archive).catch((err: unknown) => {
      if (!signal.aborted) setError(errorMessage(err));
    });
    return () => controller.abort();
  }, [archive, valid]);

  async function upload() {
    if (busy || locked || !archive || !valid || !trusted || trusted !== digest) return;
    setBusy(true);
    try {
      if (
        !(await confirm({
          title: t('apps.importStore'),
          description: [...risk, archive.name, 'SHA-256  ' + trusted].join('\n'),
          confirmText: t('apps.importStore'),
          destructive: true,
        }))
      )
        return;
      if (await onSync({ archive, digest: trusted })) onClose();
    } finally {
      setBusy(false);
    }
  }

  return (
    <AppDialog title={t('apps.importStore')} busy={busy} onClose={onClose}>
      <div className="min-h-0 space-y-4 overflow-y-auto p-card">
        <Alert variant="warning">
          <AlertDescription className="space-y-1">
            {risk.map((message) => (
              <p key={message}>{message}</p>
            ))}
          </AlertDescription>
        </Alert>
        <FormField
          label="store.tar.gz · 32 MiB"
          htmlFor={id + '-archive'}
          required
          error={archive && (!valid || invalidFormat) ? t('apps.invalidArchive') : error}
        >
          <Input
            type="file"
            id={id + '-archive'}
            accept=".tar.gz,.tgz"
            disabled={busy || locked}
            onChange={(event) => {
              setArchive(event.target.files?.[0]);
              setInvalidFormat(false);
              setExpected('');
              setDigest('');
              setError('');
            }}
          />
        </FormField>
        {valid && !invalidFormat && !error && (
          <p role="status" className="font-mono text-xs break-all text-muted-foreground">
            SHA-256 · {digest || <Spinner />}
          </p>
        )}
        <FormField
          label={t('apps.trustedDigest')}
          htmlFor={id + '-expected'}
          required
          error={mismatch ? t('apps.digestMismatch') : ''}
        >
          <Input
            id={id + '-expected'}
            disabled={busy || locked || !valid || invalidFormat || !!error}
            value={expected}
            autoComplete="off"
            spellCheck={false}
            aria-invalid={mismatch}
            className="font-mono"
            onChange={(event) => setExpected(event.target.value)}
          />
        </FormField>
      </div>
      <footer className="flex shrink-0 flex-wrap justify-end gap-2 border-t px-5 py-3">
        <Button variant="outline" disabled={busy} onClick={onClose}>
          {t('common.cancel')}
        </Button>
        <Button
          disabled={busy || locked || !trusted || trusted !== digest}
          onClick={() => void upload()}
        >
          {busy && <Spinner />}
          {t('apps.importStore')}
        </Button>
      </footer>
    </AppDialog>
  );
}
