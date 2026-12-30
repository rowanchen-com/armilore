import { useId, useState } from 'react';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/common/async-button';
import { Button } from '@/components/ui/button';
import { CardContent } from '@/components/ui/card';
import {
  Dialog,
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
  const [certName, setCertName] = useState('');
  const [certSource, setCertSource] = useState<CertSource>('self_signed');
  const [certDomains, setCertDomains] = useState('');
  const [certPem, setCertPem] = useState('');
  const [keyPem, setKeyPem] = useState('');

  const [saving, setSaving] = useState(false);
  const manual = certSource === 'manual';
  const ready = !!certName.trim() && (!manual || (!!certPem.trim() && !!keyPem.trim()));
  function close() {
    onCertModalChange(false);
    setCertName('');
    setCertDomains('');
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
        domains: certDomains
          .split(/[,\s]+/)
          .map((s) => s.trim())
          .filter(Boolean),
        cert_pem: manual ? certPem : undefined,
        key_pem: manual ? keyPem : undefined,
      });
      toast.success(t('common.success'));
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
          <DialogContent showCloseButton={!saving}>
            <DialogHeader>
              <DialogTitle>{t('web.addCert')}</DialogTitle>
            </DialogHeader>
            <fieldset className="min-w-0 space-y-3" disabled={saving}>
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
                <TabsList className="h-auto w-full items-stretch">
                  <TabsTrigger
                    className="h-auto min-h-8 py-1 whitespace-normal"
                    value="self_signed"
                  >
                    {t('web.certSelfSigned')}
                  </TabsTrigger>
                  <TabsTrigger className="h-auto min-h-8 py-1 whitespace-normal" value="manual">
                    {t('web.certManual')}
                  </TabsTrigger>
                </TabsList>
              </Tabs>
              <p className="text-xs text-muted-foreground">{t('web.certNote')}</p>
              <div>
                <Label
                  htmlFor={`${fieldId}-cert-name`}
                  className="mb-1 text-xs font-normal text-muted-foreground"
                >
                  {t('common.name')}
                </Label>
                <Input
                  id={`${fieldId}-cert-name`}
                  value={certName}
                  onChange={(e) => setCertName(e.target.value)}
                  placeholder={manual ? 'example.com' : 'panel-self-signed'}
                />
              </div>
              <div>
                <Label
                  htmlFor={`${fieldId}-cert-domains`}
                  className="mb-1 text-xs font-normal text-muted-foreground"
                >
                  {t('web.certDomains')}
                </Label>
                <Input
                  id={`${fieldId}-cert-domains`}
                  value={certDomains}
                  onChange={(e) => setCertDomains(e.target.value)}
                  placeholder="127.0.0.1, panel.local"
                />
              </div>
              {manual && (
                <CertificatePemFields
                  cert={certPem}
                  privateKey={keyPem}
                  onCert={setCertPem}
                  onKey={setKeyPem}
                />
              )}
            </fieldset>
            <DialogFooter>
              <Button variant="outline" disabled={saving} onClick={close}>
                {t('common.cancel')}
              </Button>
              <AsyncButton disabled={saving || !ready} onClick={handleCreateCert}>
                {t('common.create')}
              </AsyncButton>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
