import { SiteCertificateFields } from '../site-certificate-fields';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Switch } from '@/components/ui/switch';
import { FormSection } from '@/components/common/form-section';
import { useI18n } from '@/hooks/use-i18n';
import type { WorkbenchForm } from './use-workbench-form';

export function TlsTab({
  address,
  http2,
  setHttp2,
  http3,
  setHttp3,
  hsts,
  setHsts,
  hstsSub,
  setHstsSub,
  tlsProfile,
  setTlsProfile,
  onSaved,
}: WorkbenchForm['tls'] & { onSaved: () => Promise<void> }) {
  const { t } = useI18n();
  return (
    <div className="space-y-4">
      <FormSection>
        <SiteCertificateFields {...address.tls} refresh={onSaved} />
      </FormSection>
      {address.tls.https && (
        <FormSection title={t('wb.sslPolicy')}>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="flex h-control cursor-pointer items-center justify-between rounded-md border border-border/80 bg-card px-3 text-sm font-medium select-none">
              {t('wb.http2')}
              <Switch checked={http2} onCheckedChange={setHttp2} />
            </label>
            <label className="flex h-control cursor-pointer items-center justify-between rounded-md border border-border/80 bg-card px-3 text-sm font-medium select-none">
              HTTP/3 (QUIC)
              <Switch checked={http3} onCheckedChange={setHttp3} />
            </label>
            <label className="flex h-control cursor-pointer items-center justify-between rounded-md border border-border/80 bg-card px-3 text-sm font-medium select-none">
              {t('wb.hsts')}
              <Switch checked={hsts} onCheckedChange={setHsts} />
            </label>
            {hsts && (
              <label className="flex h-control cursor-pointer items-center justify-between rounded-md border border-border/80 bg-card px-3 text-sm font-medium select-none">
                {t('wb.hstsSubdomains')}
                <Switch checked={hstsSub} onCheckedChange={setHstsSub} />
              </label>
            )}
            <NativeSelect
              aria-label={t('wb.sslPolicy')}
              value={tlsProfile}
              onChange={(e) => setTlsProfile(e.target.value as 'modern' | 'intermediate')}
            >
              <NativeSelectOption value="intermediate">
                {t('wb.tlsIntermediate')}
              </NativeSelectOption>
              <NativeSelectOption value="modern">{t('wb.tlsModern')}</NativeSelectOption>
            </NativeSelect>
          </div>
        </FormSection>
      )}
    </div>
  );
}
