import { useId, useRef, useState } from 'react';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/common/async-button';
import { Button } from '@/components/ui/button';
import { CardContent } from '@/components/ui/card';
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
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { CertificatePemFields } from '@/components/common/certificate-pem-fields';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import type { CertItem, CertSource } from './types';
import { DomainRows } from './domain-rows';
import { domainValues } from './domain-values';
import { CertificateList } from './certificate-list';

interface CertificatesTabProps {
  certs: CertItem[];
  elapsed: number | null;
  isAdmin: boolean;
  certModalOpen: boolean;
  onCertModalChange: (open: boolean) => void;
  onReload: () => Promise<void>;
}

export function CertificatesTab({
  certs,
  elapsed,
  isAdmin,
  certModalOpen,
  onCertModalChange,
  onReload,
}: CertificatesTabProps) {
  const { t } = useI18n();
  const fieldId = useId();
  const submitButton = useRef<HTMLButtonElement>(null);
  const [certName, setCertName] = useState('');
  const [certSource, setCertSource] = useState<CertSource>('self_signed');
  const [certDomains, setCertDomains] = useState(['']);
  const [certPem, setCertPem] = useState('');
  const [keyPem, setKeyPem] = useState('');

  const [saving, setSaving] = useState(false);
  const manual = certSource === 'manual';
  const domains = domainValues(certDomains, 'certificate');
  const ready =
    domains.valid && !!certName.trim() && (!manual || (!!certPem.trim() && !!keyPem.trim()));
  function close() {
    onCertModalChange(false);
    setCertName('');
    setCertDomains(['']);
    setCertPem('');
    setKeyPem('');
    setCertSource('self_signed');
  }

  async function handleCreateCert() {
    if (!isAdmin || !ready || saving) return;
    setSaving(true);
    try {
      await api.post('/certificates', {
        name: certName.trim(),
        source: certSource,
        domains: domains.names.filter(Boolean),
        cert_pem: manual ? certPem : undefined,
        key_pem: manual ? keyPem : undefined,
      });
      toast.success(t('common.changesSaved'));
      close();
      await onReload();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <CardContent className="space-y-4">
        <CertificateList certs={certs} elapsed={elapsed} isAdmin={isAdmin} reload={onReload} />
      </CardContent>

      {isAdmin && (
        <Dialog
          open={certModalOpen}
          onOpenChange={(open) => {
            if (!open && !saving) close();
          }}
        >
          <DialogContent drawer showCloseButton={!saving} aria-describedby={undefined}>
            <DialogHeader>
              <DialogTitle>{t('web.addCert')}</DialogTitle>
            </DialogHeader>
            <form
              className="flex min-h-0 flex-1 flex-col"
              onSubmit={(event) => {
                event.preventDefault();
                submitButton.current?.click();
              }}
            >
              <DialogBody>
                <fieldset disabled={saving} className="min-w-0 space-y-5">
                  <Tabs
                    value={certSource}
                    onValueChange={(value) => {
                      if (value !== certSource) {
                        setCertSource(value as CertSource);
                        setCertPem('');
                        setKeyPem('');
                      }
                    }}
                  >
                    <TabsList className="w-full">
                      <TabsTrigger value="self_signed">{t('web.certSelfSigned')}</TabsTrigger>
                      <TabsTrigger value="manual">{t('web.certManual')}</TabsTrigger>
                    </TabsList>
                  </Tabs>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    {t('web.certNote')}
                  </p>
                  <div className="space-y-1.5">
                    <Label
                      htmlFor={`${fieldId}-cert-name`}
                      className="text-sm font-medium text-subtle-foreground"
                    >
                      {t('common.name')}
                    </Label>
                    <Input
                      id={`${fieldId}-cert-name`}
                      autoFocus
                      value={certName}
                      onChange={(e) => setCertName(e.target.value)}
                      placeholder={manual ? 'example.com' : 'panel-self-signed'}
                    />
                  </div>
                  <DomainRows
                    label={t('web.certDomains')}
                    values={certDomains}
                    onChange={setCertDomains}
                    issues={domains.issues}
                    placeholder="panel.example.com"
                  />
                  {manual && (
                    <CertificatePemFields
                      cert={certPem}
                      privateKey={keyPem}
                      onCert={setCertPem}
                      onKey={setKeyPem}
                    />
                  )}
                </fieldset>
              </DialogBody>
              <DialogFooter>
                <Button type="button" variant="outline" disabled={saving} onClick={close}>
                  {t('common.cancel')}
                </Button>
                <AsyncButton
                  ref={submitButton}
                  disabled={saving || !ready}
                  onClick={handleCreateCert}
                >
                  {t('common.create')}
                </AsyncButton>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
