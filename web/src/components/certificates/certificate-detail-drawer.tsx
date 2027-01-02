import { useEffect, useState, type ReactNode } from 'react';
import { DownloadSimple, PencilSimple } from '@phosphor-icons/react';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/common/async-button';
import { CopyButton } from '@/components/common/copy-button';
import { StatusBadge } from '@/components/common/status-badge';
import { Badge } from '@/components/ui/badge';
import { PublishFields } from './publish-fields';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import type { CertItem } from '@/components/websites/types';
import { useI18n } from '@/hooks/use-i18n';
import { api, apiRequest, errorMessage } from '@/lib/api';
import { formatTimestamp } from '@/lib/format';
import {
  applyPanel,
  canApplyPanel,
  certificateMethod,
  daysLeft,
  describeCertificate,
  downloadCertificate,
  primaryDomain,
  useCertificateElapsed,
} from './certificate';

interface Detail extends CertItem {
  push_dir: string;
  post_hook: string;
  cert_pem: string;
  key_pem: string;
  panel_cert_path: string;
  panel_key_path: string;
  site_cert_path: string;
  site_key_path: string;
}

interface Props {
  cert: CertItem;
  isAdmin: boolean;
  listElapsed?: number;
  onClose: () => void;
  onUpdate?: (cert: CertItem) => void;
  reload: () => Promise<void>;
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-1 py-2.5 sm:grid-cols-[minmax(0,32%)_1fr] sm:gap-4">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 wrap-anywhere">{children || '—'}</dd>
    </div>
  );
}

function CopyValue({ value }: { value: string }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <code className="min-w-0 text-xs break-all">{value || '—'}</code>
      {value && <CopyButton text={value} size="icon-xs" variant="outline" />}
    </div>
  );
}

export function CertificateDetailDrawer({
  cert,
  isAdmin,
  listElapsed = 0,
  onClose,
  onUpdate,
  reload,
}: Props) {
  const { t } = useI18n();
  const [detail, setDetail] = useState<Detail>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState(0);
  const [saving, setSaving] = useState(false);
  const [draft, setDraft] = useState<string>();
  const elapsed = useCertificateElapsed(loaded) ?? listElapsed;
  const data = detail ?? cert;
  const { remaining, status } = describeCertificate(data, elapsed);
  const domain = primaryDomain(data);
  const loading = isAdmin && !detail && !error;
  const busy = loading || saving;

  // Keep the private key in this drawer only. The polling and panel caches hold metadata only.
  useEffect(() => {
    if (!isAdmin) return;
    const controller = new AbortController();
    const { signal } = controller;
    void apiRequest<Detail>(`/certificates/${cert.id}/detail`, {
      method: 'POST',
      cache: 'no-store',
      writeTarget: null,
      signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
    }).then(
      (result) => {
        if (signal.aborted) return;
        setDetail(result);
        setLoaded(Date.now());
      },
      (err: unknown) => {
        if (!signal.aborted) setError(errorMessage(err));
      },
    );
    return () => controller.abort();
  }, [cert.id, isAdmin, attempt]);

  async function run(action: () => Promise<unknown>) {
    setSaving(true);
    try {
      await action();
    } finally {
      setSaving(false);
    }
  }

  async function saveNote() {
    const description = draft?.trim() ?? '';
    await api.put('/certificates/' + data.id, { description });
    setDetail((old) => old && { ...old, description });
    setDraft(undefined);
    toast.success(t('common.changesSaved'));
    await reload();
  }

  async function apply() {
    const result = await applyPanel(data.id, data.fingerprint);
    toast.success(t(result.applied ? 'set.certApplied' : 'set.certStored'));
    onClose();
    await reload();
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent
        drawer
        showCloseButton={!busy}
        allowOutsideInteraction={!busy}
        aria-describedby={undefined}
      >
        <DialogHeader>
          <DialogTitle className="wrap-anywhere">{domain}</DialogTitle>
        </DialogHeader>
        <Tabs defaultValue="info" className="min-h-0 flex-1 gap-0">
          {isAdmin && (
            <TabsList className="mx-5 mt-4 grid h-auto w-auto shrink-0 grid-cols-3 sm:mx-6">
              {(['info', 'cert', 'key'] as const).map((value) => (
                <TabsTrigger
                  key={value}
                  value={value}
                  className="min-h-8 whitespace-normal wrap-anywhere"
                  disabled={saving || (value !== 'info' && !detail)}
                >
                  {t(value === 'info' ? 'cert.info' : value === 'cert' ? 'cert.chain' : 'cert.key')}
                </TabsTrigger>
              ))}
            </TabsList>
          )}
          <DialogBody>
            {loading && (
              <p role="status" className="mb-2 text-sm text-muted-foreground">
                {t('common.loading')}
              </p>
            )}
            {error && (
              <div
                role="alert"
                className="mb-2 flex items-center justify-between gap-2 text-sm text-destructive"
              >
                {error}
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setError('');
                    setAttempt((n) => n + 1);
                  }}
                >
                  {t('common.refresh')}
                </Button>
              </div>
            )}
            <TabsContent value="info">
              <dl className="divide-y text-sm">
                <Field label={t('cert.primary')}>{domain}</Field>
                <Field label={t('cert.others')}>
                  {data.other_domains.length > 0 && (
                    <ul className="max-h-44 overflow-y-auto">
                      {data.other_domains.map((name) => (
                        <li key={name}>{name}</li>
                      ))}
                    </ul>
                  )}
                </Field>
                <Field label={t('cert.subjectCn')}>{data.subject_cn}</Field>
                <Field label={t('cert.issuer')}>
                  <span title={data.issuer_dn}>{data.issuer_org || '—'}</span>
                </Field>
                <Field label={t('cert.issuerCn')}>{data.issuer_cn}</Field>
                <Field label={t('cert.algorithm')}>{data.key_algorithm}</Field>
                <Field label="SHA-256">
                  <CopyValue value={data.fingerprint} />
                </Field>
                <Field label={t('cert.starts')}>{formatTimestamp(data.not_before)}</Field>
                <Field label={t('common.expiresAt')}>
                  <div className="flex flex-wrap items-center gap-2 tabular-nums">
                    {formatTimestamp(data.not_after)}
                    {data.not_after > 0 && (
                      <Badge
                        variant={
                          status === 'expired'
                            ? 'destructive'
                            : status === 'expiring'
                              ? 'warning'
                              : 'secondary'
                        }
                      >
                        {daysLeft(t, remaining)}
                      </Badge>
                    )}
                  </div>
                </Field>
                <Field label={t('cert.method')}>
                  {certificateMethod(t, data.source, data.challenge_type)}
                  {data.account_name && ' · ' + data.account_name}
                  {data.staging && (
                    <Badge className="ml-1" variant="warning">
                      {t('cert.staging')}
                    </Badge>
                  )}
                </Field>
                <Field label={t('common.created')}>{formatTimestamp(data.created_at)}</Field>
                {data.name !== domain && <Field label={t('common.name')}>{data.name}</Field>}
                <Field label={t('web.remark')}>
                  {draft === undefined ? (
                    <div className="flex items-start justify-between gap-2 whitespace-pre-wrap">
                      {data.description || '—'}
                      {isAdmin && (
                        <Button
                          size="icon-xs"
                          variant="ghost"
                          aria-label={t('cert.editNote')}
                          title={t('cert.editNote')}
                          disabled={busy}
                          onClick={() => setDraft(data.description)}
                        >
                          <PencilSimple />
                        </Button>
                      )}
                    </div>
                  ) : (
                    <div className="space-y-2">
                      <Textarea
                        autoFocus
                        disabled={saving}
                        maxLength={1000}
                        aria-label={t('web.remark')}
                        value={draft}
                        onChange={(e) => setDraft(e.target.value)}
                      />
                      <div className="flex justify-end gap-2">
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={saving}
                          onClick={() => setDraft(undefined)}
                        >
                          {t('common.cancel')}
                        </Button>
                        <AsyncButton
                          size="sm"
                          disabled={saving || draft.trim() === data.description}
                          onClick={() => run(saveNote)}
                        >
                          {t('common.save')}
                        </AsyncButton>
                      </div>
                    </div>
                  )}
                </Field>
                <Field label={t('cert.bindings')}>
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant={data.bound_panel ? 'success' : 'outline'}>
                      {t('cert.panel')} ·{' '}
                      {t(data.bound_panel ? 'common.enabled' : 'common.disabled')}
                    </Badge>
                    {data.bound_acme && (
                      <Badge variant="outline">
                        {t('cert.order')}
                        {data.acme_order_id && ' #' + data.acme_order_id}
                      </Badge>
                    )}
                  </div>
                  <ul className="max-h-48 divide-y overflow-y-auto">
                    {data.bound_sites.map((site) => (
                      <li key={site.id} className="flex items-center justify-between gap-2 py-2">
                        <span>
                          {site.domain}
                          {site.name && site.name !== site.domain && ' · ' + site.name}
                        </span>
                        <StatusBadge status={site.enabled ? 'enabled' : 'disabled'} />
                      </li>
                    ))}
                  </ul>
                </Field>
                {detail &&
                  [detail.panel_cert_path, detail.site_cert_path].map(
                    (path) =>
                      path && (
                        <Field label={t('cert.certPath')} key={path}>
                          <CopyValue value={path} />
                        </Field>
                      ),
                  )}
                {detail &&
                  [detail.panel_key_path, detail.site_key_path].map(
                    (path) =>
                      path && (
                        <Field label={t('cert.keyPath')} key={path}>
                          <CopyValue value={path} />
                        </Field>
                      ),
                  )}
              </dl>
              {isAdmin && detail && (
                <PublishFields
                  key={detail.fingerprint}
                  data={detail}
                  busy={saving}
                  setBusy={setSaving}
                />
              )}
            </TabsContent>
            {isAdmin &&
              detail &&
              (['cert', 'key'] as const).map((part) => {
                const privateKey = part === 'key';
                const text = privateKey ? detail.key_pem : detail.cert_pem;
                const file = privateKey ? 'privkey.pem' : 'fullchain.pem';
                return (
                  <TabsContent key={part} value={part} className="space-y-3">
                    {privateKey && (
                      <p className="rounded-md bg-muted p-3 text-sm">{t('cert.keyHint')}</p>
                    )}
                    <Textarea
                      readOnly
                      autoComplete="off"
                      spellCheck={false}
                      aria-label={file}
                      wrap="off"
                      className="h-[50dvh] font-mono text-xs leading-relaxed"
                      value={text}
                    />
                    <div className="flex flex-wrap justify-end gap-2">
                      <CopyButton
                        variant="outline"
                        showLabel
                        label={t(privateKey ? 'cert.copyKey' : 'cert.copyChain')}
                        text={text}
                      />
                      <AsyncButton
                        variant="outline"
                        disabled={busy}
                        onClick={() => run(() => downloadCertificate(data, part))}
                      >
                        <DownloadSimple />
                        {t('fs.download')} {file}
                      </AsyncButton>
                    </div>
                  </TabsContent>
                );
              })}
          </DialogBody>
        </Tabs>
        {isAdmin && (
          <DialogFooter>
            <AsyncButton
              variant="outline"
              disabled={busy}
              confirm={{ title: t('cert.zip'), description: t('cert.exportHint') }}
              onClick={() => run(() => downloadCertificate(data))}
            >
              <DownloadSimple />
              {t('cert.zip')}
            </AsyncButton>
            {data.source === 'manual' && onUpdate && (
              <Button
                variant="outline"
                disabled={busy}
                onClick={() =>
                  onUpdate({
                    ...cert,
                    primary_domain: data.primary_domain,
                    description: data.description,
                    fingerprint: data.fingerprint,
                  })
                }
              >
                {t('cert.update')}
              </Button>
            )}
            {canApplyPanel(data, elapsed) && (
              <AsyncButton
                disabled={busy}
                confirm={{
                  title: t('cert.applyPanel') + ' · ' + domain,
                  description: t('cert.applyHint'),
                }}
                onClick={() => run(apply)}
              >
                {t('cert.applyPanel')}
              </AsyncButton>
            )}
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}
