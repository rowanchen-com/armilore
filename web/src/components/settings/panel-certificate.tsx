import { useEffect, useId, useState } from 'react';
import { ArrowsClockwise } from '@phosphor-icons/react';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/common/async-button';
import { CertificatePemFields } from '@/components/common/certificate-pem-fields';
import { CopyButton } from '@/components/common/copy-button';
import { Button } from '@/components/ui/button';
import {
  DialogPresence,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { isStaging, missingNames, useCertificateElapsed } from '@/components/certificates/certificate';
import type { CertItem } from '@/components/websites/types';
import { useI18n } from '@/hooks/use-i18n';
import { api, apiRequest, errorMessage } from '@/lib/api';
import { formatTimestamp } from '@/lib/format';

interface Current {
  mode: string;
  tls_active: boolean;
  binding: { id: number; name: string; fingerprint: string } | null;
  fingerprint: string | null;
  not_before: number | null;
  not_after: number | null;
  server_time: number;
}

function useCertificateData<T>(path: string) {
  const [data, setData] = useState<{ value: T; loaded: number }>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void apiRequest<T>(path, { signal }).then(
      (value) => {
        if (!signal.aborted) setData({ value, loaded: Date.now() });
      },
      (e: unknown) => {
        if (!signal.aborted) setError(errorMessage(e));
      },
    );
    return () => controller.abort();
  }, [path, attempt]);
  function reload() {
    setData(undefined);
    setError('');
    setAttempt((n) => n + 1);
  }
  const elapsed = useCertificateElapsed(data?.loaded ?? 0);
  return { data: data?.value, error, reload, elapsed: elapsed ?? 0 };
}

export function PanelCertificate({ domain, disabled }: { domain: string; disabled: boolean }) {
  const { t } = useI18n();
  const { data: current, error, reload, elapsed } = useCertificateData<Current>('/panel/cert');
  const [open, setOpen] = useState(false);
  const now = (current?.server_time ?? 0) + elapsed;
  const outOfSync = current?.binding && current.binding.fingerprint !== current.fingerprint;
  const validity = !current?.not_after
    ? 'cert.unknown'
    : current.not_after <= now
      ? 'status.expired'
      : current.not_before && current.not_before > now
        ? 'cert.future'
        : current.not_after - now <= 30 * 86400
          ? 'cert.expiring'
          : null;
  return (
    <section className="space-y-1 border-t pt-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="me-auto text-sm font-medium">{t('cert.panel')}</h3>
        <Button
          size="icon-sm"
          variant="ghost"
          type="button"
          aria-label={t('common.refresh')}
          onClick={reload}
          disabled={!current && !error}
        >
          <ArrowsClockwise className="size-4" />
        </Button>
        <Button
          size="sm"
          variant="outline"
          type="button"
          onClick={() => setOpen(true)}
          disabled={disabled || !current}
        >
          {t('set.replaceCert')}
        </Button>
      </div>
      {current ? (
        <>
          <p className="flex flex-wrap items-center gap-x-2 text-sm">
            <span className="break-all">
              {current.binding?.name ??
                (current.mode === 'self_signed' ? t('cert.selfSigned') : 'PEM')}
            </span>
            {current.not_after && (
              <span className="text-xs text-muted-foreground">
                {t('web.certExpires')} {formatTimestamp(current.not_after)}
              </span>
            )}
            {validity && <span className="text-xs text-destructive">{t(validity)}</span>}
          </p>
          {current.fingerprint && (
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              SHA-256
              <code className="min-w-0 truncate select-all" title={current.fingerprint}>
                {current.fingerprint}
              </code>
              <CopyButton text={current.fingerprint} variant="ghost" size="icon-xs" />
            </div>
          )}
          {outOfSync && (
            <p role="status" className="text-xs text-destructive">
              {t('set.certOutOfSync')}
            </p>
          )}
          {disabled && <p className="text-xs text-muted-foreground">{t('set.certSaveFirst')}</p>}
          <DialogPresence>
            {open && (
              <ReplaceCertificate
                current={current}
                domain={domain}
                close={(saved) => {
                  setOpen(false);
                  if (saved) reload();
                }}
              />
            )}
          </DialogPresence>
        </>
      ) : (
        <p role="status" className="text-xs text-muted-foreground">
          {error || t('common.loading')}
        </p>
      )}
    </section>
  );
}

function ReplaceCertificate({
  current,
  domain,
  close,
}: {
  current: Current;
  domain: string;
  close: (saved: boolean) => void;
}) {
  const { t } = useI18n();
  const field = useId();
  const { data: library, error, reload, elapsed } = useCertificateData<CertItem[]>('/certificates');
  const [source, setSource] = useState('bind');
  const [id, setId] = useState('');
  const [cert, setCert] = useState('');
  const [key, setKey] = useState('');
  const [saving, setSaving] = useState(false);
  const selected = library?.find((item) => String(item.id) === id);
  function reason(item: CertItem) {
    const now = item.server_time + elapsed;
    if (isStaging(item)) return t('cert.staging');
    if (item.not_after && item.not_after <= now) return t('status.expired');
    if (item.not_before > now) return t('cert.future');
    if (domain && missingNames(item, [domain]).length) return t('cert.mismatch');
    if (item.bound_panel && current.fingerprint === item.fingerprint) return t('cert.panel');
    return '';
  }
  const generating = source === 'regenerate_self_signed';
  const ready =
    generating ||
    (source === 'upload' ? !!cert.trim() && !!key.trim() : selected && !reason(selected));
  async function apply() {
    if (!ready || saving) return;
    setSaving(true);
    try {
      const fields =
        source === 'bind'
          ? { certificate_id: selected?.id, fingerprint: selected?.fingerprint }
          : source === 'upload'
            ? { cert_pem: cert.trim() + '\n', key_pem: key.trim() + '\n' }
            : {};
      const result = await api.post<{ applied: boolean }>('/panel/cert', {
        action: source,
        current_fingerprint: current.fingerprint ?? '',
        ...fields,
      });
      toast.success(t(result.applied ? 'set.certApplied' : 'set.certStored'));
      close(true);
    } finally {
      setSaving(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) close(false);
      }}
    >
      <DialogContent className="max-w-xl" showCloseButton={!saving}>
        <DialogHeader>
          <DialogTitle>{t('set.replaceCert')}</DialogTitle>
        </DialogHeader>
        <fieldset className="min-w-0 space-y-3" disabled={saving}>
          <Tabs
            value={source}
            onValueChange={(value) => {
              setSource(value);
              setCert('');
              setKey('');
            }}
          >
            <TabsList className="h-auto w-full items-stretch">
              <TabsTrigger className="h-auto min-h-8 whitespace-normal" value="bind">
                {t('web.certs')}
              </TabsTrigger>
              <TabsTrigger value="upload" className="h-auto min-h-8">
                PEM
              </TabsTrigger>
              <TabsTrigger
                className="h-auto min-h-8 whitespace-normal"
                value="regenerate_self_signed"
              >
                {t('cert.selfSigned')}
              </TabsTrigger>
            </TabsList>
          </Tabs>
          {domain && (
            <p className="text-sm break-all">
              {t('set.bindDomain')} · {domain}
            </p>
          )}
          {source === 'bind' && (
            <>
              <div className="flex items-center gap-2">
                <Label htmlFor={field} className="me-auto">
                  {t('web.cert')}
                </Label>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  type="button"
                  aria-label={t('common.refresh')}
                  disabled={!library && !error}
                  onClick={() => {
                    setId('');
                    reload();
                  }}
                >
                  <ArrowsClockwise className="size-4" />
                </Button>
              </div>
              {library?.length ? (
                <NativeSelect
                  id={field}
                  value={id}
                  onChange={(e) => setId(e.target.value)}
                  className="w-full"
                >
                  <NativeSelectOption value="">{t('set.chooseCert')}</NativeSelectOption>
                  {library.map((item) => {
                    const problem = reason(item);
                    return (
                      <NativeSelectOption
                        key={item.id}
                        value={String(item.id)}
                        disabled={!!problem}
                      >
                        {item.name} · {item.domains.join(', ') || item.issuer}{' '}
                        {problem && ' · ' + problem}
                      </NativeSelectOption>
                    );
                  })}
                </NativeSelect>
              ) : (
                <p role="status" className="text-sm">
                  {error || t(library ? 'common.empty' : 'common.loading')}
                </p>
              )}
              {selected && (
                <p className="text-xs break-all">
                  {t('web.certExpires')} {formatTimestamp(selected.not_after)} · SHA-256{' '}
                  {selected.fingerprint}
                </p>
              )}
              <p className="text-xs text-muted-foreground">{t('set.certFollows')}</p>
            </>
          )}
          {source === 'upload' && (
            <CertificatePemFields cert={cert} privateKey={key} onCert={setCert} onKey={setKey} />
          )}
          {generating && <p className="text-sm">{t('set.regenCertDesc')}</p>}
          <p className="rounded-md bg-muted p-3 text-sm">
            {t(current.tls_active ? 'set.certLiveHint' : 'set.certOfflineHint')}
          </p>
        </fieldset>
        <DialogFooter>
          <Button variant="outline" onClick={() => close(false)} disabled={saving}>
            {t('common.cancel')}
          </Button>
          <AsyncButton onClick={apply} disabled={!ready || saving}>
            {t(generating ? 'set.regenCertConfirm' : 'set.replaceCert')}
          </AsyncButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
