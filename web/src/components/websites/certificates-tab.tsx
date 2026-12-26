import { useId, useState } from 'react';
import { Trash as Trash2 } from '@phosphor-icons/react';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/async-button';
import { StatusBadge } from '@/components/status-badge';
import { Badge } from '@/components/ui/badge';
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import { formatTimestamp } from '@/lib/format';
import { certValidity, type CertItem, type CertSource } from './types';

interface CertificatesTabProps {
  certs: CertItem[];
  certsLoadedAt: number;
  isAdmin: boolean;
  certModalOpen: boolean;
  onCertModalChange: (open: boolean) => void;
  onReload: () => Promise<void>;
}

export function CertificatesTab({
  certs,
  certsLoadedAt,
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

  async function handleDeleteCert(cert: CertItem) {
    if (!isAdmin) return;
    try {
      await api.delete(`/certificates/${cert.id}`);
      await onReload();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  async function handleCreateCert() {
    if (!isAdmin || !certName.trim()) return;
    try {
      await api.post('/certificates', {
        name: certName.trim(),
        source: certSource,
        domains: certDomains
          .split(/[,\s]+/)
          .map((s) => s.trim())
          .filter(Boolean),
        cert_pem: certPem,
        key_pem: keyPem,
      });
      toast.success(t('common.create'));
      onCertModalChange(false);
      setCertName('');
      setCertDomains('');
      setCertPem('');
      setKeyPem('');
      await onReload();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  return (
    <>
      <CardContent className="space-y-4">
        <div className="rounded-md border bg-muted px-3.5 py-2.5 text-xs text-subtle-foreground">
          {t('web.certNote')}
        </div>
        <div className="overflow-hidden rounded-md border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('common.name')}</TableHead>
                <TableHead>{t('web.certSource')}</TableHead>
                <TableHead>{t('web.certSan')}</TableHead>
                <TableHead>{t('web.certExpires')}</TableHead>
                <TableHead className="text-right">{t('common.actions')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {certs.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={5} className="py-10 text-center text-muted-foreground">
                    {t('common.empty')}
                  </TableCell>
                </TableRow>
              ) : (
                certs.map((c) => (
                  <TableRow key={c.id}>
                    <TableCell className="font-medium">{c.name}</TableCell>
                    <TableCell>
                      <Badge variant={c.source === 'self_signed' ? 'default' : 'secondary'}>
                        {c.issuer}
                      </Badge>
                    </TableCell>
                    <TableCell className="font-mono text-xs tabular-nums">
                      {(c.domains || []).join(', ') || '—'}
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center gap-2">
                        <span className="font-mono tabular-nums">
                          {formatTimestamp(c.not_after)}
                        </span>
                        {c.not_after > 0 && certsLoadedAt > 0 && (
                          <StatusBadge status={certValidity(c.not_after, certsLoadedAt)} />
                        )}
                      </div>
                    </TableCell>
                    <TableCell className="text-right">
                      {isAdmin && (
                        <AsyncButton
                          variant="ghost"
                          size="icon-sm"
                          disabled={c.bound_panel}
                          aria-label={t('common.delete')}
                          title={t('common.delete')}
                          confirm={{
                            title: t('web.certDeleteTitle', { name: c.name }),
                            description: t('web.certDeleteDesc'),
                            confirmText: t('common.delete'),
                            destructive: true,
                          }}
                          onClick={() => handleDeleteCert(c)}
                        >
                          <Trash2 className="text-destructive" />
                        </AsyncButton>
                      )}
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>
      </CardContent>

      {isAdmin && (
        <Dialog open={certModalOpen} onOpenChange={onCertModalChange}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{t('web.addCert')}</DialogTitle>
            </DialogHeader>
            <div className="space-y-3">
              <Tabs
                value={certSource}
                onValueChange={(value) => setCertSource(value as CertSource)}
              >
                <TabsList className="w-full">
                  <TabsTrigger value="self_signed">{t('web.certSelfSigned')}</TabsTrigger>
                  <TabsTrigger value="manual">{t('web.certManual')}</TabsTrigger>
                </TabsList>
              </Tabs>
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
                  placeholder="panel-self-signed"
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
              {certSource === 'manual' && (
                <>
                  <div>
                    <Label
                      htmlFor={`${fieldId}-cert-pem`}
                      className="mb-1 text-xs font-normal text-muted-foreground"
                    >
                      {t('web.certPem')}
                    </Label>
                    <Textarea
                      id={`${fieldId}-cert-pem`}
                      value={certPem}
                      onChange={(e) => setCertPem(e.target.value)}
                      placeholder="-----BEGIN CERTIFICATE-----"
                      className="font-mono text-xs tabular-nums"
                    />
                  </div>
                  <div>
                    <Label
                      htmlFor={`${fieldId}-key-pem`}
                      className="mb-1 text-xs font-normal text-muted-foreground"
                    >
                      {t('web.keyPem')}
                    </Label>
                    <Textarea
                      id={`${fieldId}-key-pem`}
                      value={keyPem}
                      onChange={(e) => setKeyPem(e.target.value)}
                      placeholder="-----BEGIN PRIVATE KEY-----"
                      className="font-mono text-xs tabular-nums"
                    />
                  </div>
                </>
              )}
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => onCertModalChange(false)}>
                {t('common.cancel')}
              </Button>
              <AsyncButton onClick={handleCreateCert}>{t('common.create')}</AsyncButton>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
