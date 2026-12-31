import { useEffect, useRef, useState } from 'react';
import { AsyncButton } from '@/components/common/async-button';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useI18n } from '@/hooks/use-i18n';
import { apiRequest, ApiRequestError } from '@/lib/api';
import { formatBytes } from '@/lib/format';
import type { Translate } from '@/lib/i18n';

type FileInfo = { filename: string | null; size: number | null };
type Unavailable = { reason: string; code?: number };

function explanation({ reason, code }: Unavailable, t: Translate) {
  switch (reason) {
    case 'invalid':
      return t('fs.fetchPublic');
    case 'blocked':
      return t('jobs.httpBlocked');
    case 'certificate':
      return t('jobs.httpTls');
    case 'timeout':
      return t('status.timeout');
    case 'protocol':
      return t('fs.fetchProtocol');
    case 'http':
      return t('fs.fetchHeadError', { code: String(code) });
    default:
      return t('common.networkError');
  }
}

type Props = {
  url: string;
  valid: boolean;
  name: string;
  capacity?: number;
  onChange: (value: string) => void;
  onName: (value: string) => void;
};

export function RemoteSource({ url, valid, name, capacity, onChange, onName }: Props) {
  const { locale, t } = useI18n();
  const request = useRef<AbortController | null>(null);
  const [info, setInfo] = useState<FileInfo | Unavailable>();
  const serverName = info && 'filename' in info ? info.filename : null;
  useEffect(() => () => request.current?.abort(), []);

  // No automatic network access when typing or pasting a signed link.
  async function inspect() {
    const controller = new AbortController();
    request.current = controller;
    setInfo(undefined);
    try {
      const result = await apiRequest<FileInfo | Unavailable>('/files/fetch-url/info', {
        method: 'POST',
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]),
        body: JSON.stringify({ url: url.trim() }),
      });
      if (!controller.signal.aborted) setInfo(result ?? { reason: 'network' });
    } catch (err) {
      if (controller.signal.aborted) return;
      if (err instanceof ApiRequestError && err.status === 429) throw new Error(t('fs.fetchBusy'));
      if (err instanceof DOMException && err.name === 'TimeoutError') {
        setInfo({ reason: 'timeout' });
        return;
      }
      throw err;
    } finally {
      if (request.current === controller) request.current = null;
    }
  }

  return (
    <div className="min-w-0 space-y-1.5">
      <div className="flex flex-wrap items-center justify-between gap-x-2">
        <Label htmlFor="fetch-url">{t('fsx.remoteUrl')}</Label>
        <AsyncButton size="xs" variant="link" className="px-0" disabled={!valid} onClick={inspect}>
          {t('fs.fetchInfo')}
        </AsyncButton>
      </div>
      <Input
        id="fetch-url"
        autoFocus
        type="url"
        autoComplete="off"
        spellCheck={false}
        value={url}
        onChange={(e) => {
          request.current?.abort();
          setInfo(undefined);
          onChange(e.target.value);
        }}
        aria-invalid={!!url.trim() && !valid}
        placeholder="https://example.com/archive.tar.gz"
      />
      {!!url.trim() && !valid && (
        <p role="alert" className="text-sm text-destructive">
          {t('fs.fetchUrlError')}
        </p>
      )}
      {info && (
        <div
          role="status"
          className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground"
        >
          {'reason' in info ? (
            explanation(info, t)
          ) : (
            <>
              {info.size != null && (
                <span className="tabular-nums" title={info.size.toLocaleString(locale) + ' B'}>
                  {formatBytes(info.size)}
                </span>
              )}
              {info.size != null && capacity != null && info.size > capacity && (
                <span role="alert" className="text-destructive">
                  {t('fs.fetchShort')}
                </span>
              )}
              {serverName ? (
                <>
                  <bdi className="min-w-0 break-all font-mono text-foreground">{serverName}</bdi>
                  {serverName !== name && (
                    <Button
                      size="xs"
                      type="button"
                      variant="outline"
                      onClick={() => onName(serverName)}
                    >
                      {t('fs.fetchUseName')}
                    </Button>
                  )}
                </>
              ) : (
                info.size == null && t('fs.fetchNoInfo')
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
