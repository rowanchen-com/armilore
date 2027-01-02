import { useEffect, useId, useState } from 'react';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/common/async-button';
import { CertificatePemFields } from '@/components/common/certificate-pem-fields';
import { NativeInput } from '@/components/ui/native-input';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { domainValues, siteName } from '@/components/websites/domain-values';
import type { CertItem } from '@/components/websites/types';
import { useI18n } from '@/hooks/use-i18n';
import { api, apiRequest, errorMessage } from '@/lib/api';
import { canonicalIp } from '@/lib/network';
import { AuthoritySelect } from './ca-tab';
import { applyPanel, day, primaryDomain } from './certificate';

interface Props {
  cert?: CertItem;
  mode: 'upload' | 'self_signed' | 'note';
  onClose: () => void;
  reload: () => Promise<void>;
}

const validityOptions = {
  '365': 'cert.oneYear',
  '1095': 'cert.threeYears',
  '3650': 'cert.tenYears',
  custom: 'cert.customDays',
} as const;

export function CertificateEditor({ cert, mode, onClose, reload }: Props) {
  const { t } = useI18n();
  const id = useId();
  const signing = mode === 'self_signed';
  const note = mode === 'note';
  const [saving, setSaving] = useState(false);
  const [description, setDescription] = useState(cert?.description ?? '');
  const [name, setName] = useState('');
  const [input, setInput] = useState('pem');
  const [chain, setChain] = useState('');
  const [key, setKey] = useState('');
  const [domains, setDomains] = useState(cert?.domains.join('\n') ?? '');
  const [organization, setOrganization] = useState(cert?.subject_org || 'Armilore');
  const [ca, setCa] = useState(cert?.ca_id ?? 0);
  const [algorithm, setAlgorithm] = useState(
    cert?.key_algorithm === 'ECDSA P-384'
      ? 'ecdsa_p384'
      : cert?.key_algorithm === 'RSA 4096'
        ? 'rsa_4096'
        : cert?.key_algorithm === 'RSA 3072'
          ? 'rsa_3072'
          : cert?.key_algorithm.startsWith('RSA')
            ? 'rsa_2048'
            : 'ecdsa_p256',
  );
  const originalDays = cert ? Math.round((cert.not_after - cert.not_before) / day) : 3650;
  const [duration, setDuration] = useState(
    Object.hasOwn(validityOptions, originalDays) ? String(originalDays) : 'custom',
  );
  const [customDays, setCustomDays] = useState(String(originalDays));
  const [panel, setPanel] = useState(false);
  const host = window.location.hostname.replace(/^\[(.+)\]$/, '$1');
  const [hostIp, setHostIp] = useState<string>();
  useEffect(() => {
    if (!signing || canonicalIp(host)) return;
    // A DNS name can front the panel. Offer the configured server IP separately.
    const controller = new AbortController();
    void apiRequest<{ host_ip: string }>('/apps/host-limits', {
      signal: controller.signal,
      silent: true,
    }).then(
      ({ host_ip }) => setHostIp(canonicalIp(host_ip)),
      () => undefined,
    );
    return () => controller.abort();
  }, [signing, host]);
  const validity = duration === 'custom' ? Number(customDays) : Number(duration);
  const entries = domains
    .split(/[\s,，]+/)
    .filter(Boolean)
    .map((value) => siteName(value).replace(/^\[(.+)\]$/, '$1'));
  const { names, issues, valid } = domainValues(entries, 'certificate');
  const problem = issues.find(Boolean);
  const validOptions =
    valid &&
    names.length > 0 &&
    names.length <= 100 &&
    Number.isInteger(validity) &&
    validity >= 1 &&
    validity <= 36500;
  const ready = note
    ? description.trim() !== cert?.description
    : signing
      ? validOptions
      : !!chain.trim() && !!key.trim();
  const action = note
    ? 'cert.editNote'
    : signing
      ? cert
        ? 'cert.reissue'
        : 'cert.createSelf'
      : cert
        ? 'cert.update'
        : 'web.addCert';

  async function save() {
    if (!ready || saving) return;
    setSaving(true);
    try {
      const fields = { description: description.trim(), fingerprint: cert?.fingerprint };
      if (note && cert) {
        await api.put('/certificates/' + cert.id, { description: fields.description });
      } else if (signing) {
        const { id, fingerprint } = await api.post<{ id: number; fingerprint: string }>(
          cert ? `/certificates/${cert.id}/reissue` : '/certificates/self-signed',
          {
            ...fields,
            domains: names,
            organization: organization.trim() || 'Armilore',
            validity_days: validity,
            key_type: algorithm,
            ca_id: ca || null,
          },
        );
        if (panel) {
          // Creation is committed even if the second operation cannot replace panel TLS.
          try {
            const result = await applyPanel(id, fingerprint);
            toast.success(t(result.applied ? 'set.certApplied' : 'set.certStored'));
          } catch (error) {
            toast.error(t('cert.applyFailed'), { description: errorMessage(error) });
          }
        }
      } else {
        const material =
          input === 'local'
            ? { mode: 'local', cert_path: chain.trim(), key_path: key.trim() }
            : { mode: 'pem', cert_pem: chain.trim(), key_pem: key.trim() };
        if (cert) await api.put('/certificates/' + cert.id, { ...fields, ...material });
        else await api.post('/certificates', { ...fields, ...material, name: name.trim() });
      }
      if (!panel) toast.success(t('common.changesSaved'));
      onClose();
      await reload();
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogContent drawer={!note} showCloseButton={!saving} aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle className="wrap-anywhere">
            {t(action)}
            {cert && ' · ' + primaryDomain(cert)}
          </DialogTitle>
        </DialogHeader>
        <DialogBody className={note ? 'p-0 sm:p-0' : undefined}>
          <fieldset disabled={saving} className="min-w-0 space-y-5">
            {!note && cert && (
              <p className="rounded-md bg-muted p-3 text-sm">{t('cert.replaceHint')}</p>
            )}
            {mode === 'upload' && (
              <>
                <Tabs
                  value={input}
                  onValueChange={(value) => {
                    setInput(value);
                    setChain('');
                    setKey('');
                  }}
                >
                  <TabsList className="grid h-auto w-full grid-cols-3">
                    {(['pem', 'files', 'local'] as const).map((value) => (
                      <TabsTrigger
                        key={value}
                        value={value}
                        disabled={saving}
                        className="min-h-8 whitespace-normal wrap-anywhere"
                      >
                        {t(
                          value === 'pem'
                            ? 'cert.paste'
                            : value === 'files'
                              ? 'cert.importFile'
                              : 'cert.local',
                        )}
                      </TabsTrigger>
                    ))}
                  </TabsList>
                </Tabs>
                {input === 'local' ? (
                  <>
                    <p className="text-xs text-muted-foreground">{t('cert.pathHint')}</p>
                    <div className="space-y-1.5">
                      <Label htmlFor={id + 'crt'}>{t('cert.certPath')}</Label>
                      <Input
                        id={id + 'crt'}
                        autoComplete="off"
                        placeholder="/etc/ssl/fullchain.pem"
                        value={chain}
                        onChange={(e) => setChain(e.target.value)}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor={id + 'key'}>{t('cert.keyPath')}</Label>
                      <Input
                        id={id + 'key'}
                        autoComplete="off"
                        placeholder="/etc/ssl/privkey.pem"
                        value={key}
                        onChange={(e) => setKey(e.target.value)}
                      />
                    </div>
                  </>
                ) : (
                  <CertificatePemFields
                    key={input}
                    files={input === 'files'}
                    cert={chain}
                    privateKey={key}
                    onCert={setChain}
                    onKey={setKey}
                  />
                )}
                {!cert && (
                  <div className="space-y-1.5">
                    <Label htmlFor={id + 'name'}>{t('cert.label')}</Label>
                    <Input
                      id={id + 'name'}
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder={t('cert.defaultName')}
                    />
                  </div>
                )}
              </>
            )}
            {signing && (
              <>
                <AuthoritySelect value={ca} change={setCa} />
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Label htmlFor={id + 'domains'}>{t('cert.domains')}</Label>
                    <div className="flex min-w-0 flex-wrap gap-x-3">
                      {[host, hostIp].map((address) =>
                        address ? (
                          <Button
                            key={address}
                            type="button"
                            variant="link"
                            size="sm"
                            className="max-w-full px-0"
                            disabled={names.includes(address) || names.length >= 100}
                            onClick={() =>
                              setDomains([domains.trim(), address].filter(Boolean).join('\n'))
                            }
                          >
                            <span className="truncate">{t('cert.addHost', { host: address })}</span>
                          </Button>
                        ) : null,
                      )}
                    </div>
                  </div>
                  <Textarea
                    id={id + 'domains'}
                    value={domains}
                    onChange={(e) => setDomains(e.target.value)}
                    placeholder={'example.com, *.example.com\n192.0.2.1'}
                    spellCheck={false}
                    aria-invalid={!valid || names.length > 100}
                  />
                  <p className="text-xs text-muted-foreground">{t('cert.domainHint')}</p>
                  {(problem || names.length > 100) && (
                    <p role="alert" className="text-xs text-destructive">
                      {t(problem ?? 'cert.invalidSelfSigned')}
                    </p>
                  )}
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor={id + 'org'}>{t('cert.organization')}</Label>
                  <Input
                    id={id + 'org'}
                    value={organization}
                    onChange={(e) => setOrganization(e.target.value)}
                    placeholder="Armilore"
                    maxLength={64}
                  />
                </div>
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor={id + 'validity'}>{t('cert.validity')}</Label>
                    <NativeSelect
                      id={id + 'validity'}
                      value={duration}
                      onChange={(e) => setDuration(e.target.value)}
                      disabled={saving}
                    >
                      {Object.entries(validityOptions).map(([value, label]) => (
                        <NativeSelectOption value={value} key={value}>
                          {t(label)}
                        </NativeSelectOption>
                      ))}
                    </NativeSelect>
                    {duration === 'custom' && (
                      <Input
                        type="number"
                        aria-label={t('cert.customDays')}
                        min={1}
                        max={36500}
                        value={customDays}
                        onChange={(e) => setCustomDays(e.target.value)}
                        aria-invalid={
                          !Number.isInteger(validity) || validity < 1 || validity > 36500
                        }
                      />
                    )}
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor={id + 'algorithm'}>{t('cert.algorithm')}</Label>
                    <NativeSelect
                      id={id + 'algorithm'}
                      value={algorithm}
                      onChange={(e) => setAlgorithm(e.target.value)}
                      disabled={saving}
                    >
                      <NativeSelectOption value="ecdsa_p256">ECDSA P-256</NativeSelectOption>
                      <NativeSelectOption value="ecdsa_p384">ECDSA P-384</NativeSelectOption>
                      <NativeSelectOption value="rsa_2048">RSA 2048</NativeSelectOption>
                      <NativeSelectOption value="rsa_3072">RSA 3072</NativeSelectOption>
                      <NativeSelectOption value="rsa_4096">RSA 4096</NativeSelectOption>
                    </NativeSelect>
                  </div>
                </div>
                {!cert && (
                  <label className="flex cursor-pointer items-center gap-2 text-sm">
                    <NativeInput
                      type="checkbox"
                      checked={panel}
                      onChange={(e) => setPanel(e.target.checked)}
                    />
                    {t('cert.applyAfter')}
                  </label>
                )}
              </>
            )}
            <div className="space-y-1.5">
              <Label htmlFor={id + 'note'}>{t('web.remark')}</Label>
              <Textarea
                id={id + 'note'}
                autoFocus={note}
                maxLength={1000}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </div>
          </fieldset>
        </DialogBody>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={saving} onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <AsyncButton
            disabled={saving || !ready}
            onClick={save}
            confirm={
              panel ? { title: t('cert.applyPanel'), description: t('cert.applyHint') } : undefined
            }
          >
            {t(note ? 'common.save' : action)}
          </AsyncButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
