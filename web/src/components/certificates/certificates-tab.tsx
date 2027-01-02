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
import { AcmeOrders } from './acme-orders';
import type { AcmeAccount, AcmeDns } from './acme';
import { CertificatePemFields } from '@/components/common/certificate-pem-fields';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import type { CertItem, Website } from '@/components/websites/types';
import { CertificateList } from './certificate-list';

interface CertificatesTabProps {
  accounts: AcmeAccount[];
  dnsList: AcmeDns[];
  onAccounts: () => void;
  certs: CertItem[];
  elapsed: number | null;
  isAdmin: boolean;
  sites: Website[];
  onReload: () => Promise<void>;
}

export function CertificatesTab({
  certs,
  accounts,
  dnsList,
  onAccounts,
  elapsed,
  isAdmin,
  sites,
  onReload,
}: CertificatesTabProps) {
  const { t } = useI18n();
  const fieldId = useId();
  const submitButton = useRef<HTMLButtonElement>(null);
  const [certName, setCertName] = useState('');
  const [open, setOpen] = useState(false);
  const [certPem, setCertPem] = useState('');
  const [keyPem, setKeyPem] = useState('');

  const [saving, setSaving] = useState(false);
  const ready = !!certPem.trim() && !!keyPem.trim();
  const list = { certs, elapsed, isAdmin, reload: onReload };
  function close() {
    setOpen(false);
    setCertName('');
    setCertPem('');
    setKeyPem('');
  }

  async function handleCreateCert() {
    if (!isAdmin || !ready || saving) return;
    setSaving(true);
    try {
      await api.post('/certificates', {
        name: certName.trim(),
        cert_pem: certPem,
        key_pem: keyPem,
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
        {isAdmin ? (
          <AcmeOrders
            sites={sites}
            accounts={accounts}
            dnsList={dnsList}
            list={list}
            onApplyWithoutAccount={onAccounts}
            tools={
              <Button variant="outline" onClick={() => setOpen(true)}>
                {t('web.addCert')}
              </Button>
            }
          />
        ) : (
          <CertificateList {...list} />
        )}
      </CardContent>

      {isAdmin && (
        <Dialog
          open={open}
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
                  <CertificatePemFields
                    allowImport
                    cert={certPem}
                    privateKey={keyPem}
                    onCert={setCertPem}
                    onKey={setKeyPem}
                  />
                  <div className="space-y-1.5">
                    <Label htmlFor={fieldId}>{t('cert.label')}</Label>
                    <Input
                      id={fieldId}
                      value={certName}
                      onChange={(e) => setCertName(e.target.value)}
                      placeholder={t('cert.defaultName')}
                    />
                  </div>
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
                  {t('web.addCert')}
                </AsyncButton>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
