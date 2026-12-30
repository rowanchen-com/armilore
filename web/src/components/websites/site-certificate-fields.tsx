import { useId } from 'react';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Switch } from '@/components/ui/switch';
import { useI18n } from '@/hooks/use-i18n';
import { formatTimestamp } from '@/lib/format';
import { certificateLabels, isStaging, type siteCertificate } from './certificate';

interface Props {
  selection: ReturnType<typeof siteCertificate>;
  certificate: string;
  setCertificate: (value: string) => void;
  redirect: boolean;
  setRedirect: (value: boolean) => void;
  batch?: boolean;
}

export function SiteCertificateFields({
  selection,
  certificate,
  setCertificate,
  redirect,
  setRedirect,
  batch,
}: Props) {
  const { t } = useI18n();
  const fieldId = useId();
  const { current, staging, choices } = selection;
  return (
    <>
      <div className="space-y-1.5">
        <Label htmlFor={`${fieldId}-cert`} className="text-xs font-medium text-subtle-foreground">
          {t('web.cert')}
        </Label>
        <NativeSelect
          id={`${fieldId}-cert`}
          value={certificate}
          onChange={(e) => {
            setCertificate(e.target.value);
            if (!e.target.value) setRedirect(false);
          }}
        >
          <NativeSelectOption value="">{t(batch ? 'web.cert' : 'web.noCert')}</NativeSelectOption>
          {certificate && !current && (
            <NativeSelectOption value={certificate} disabled>
              #{certificate} · {t('cert.unknown')}
            </NativeSelectOption>
          )}
          {choices.map(({ c, status, invalid, missing }) => (
            <NativeSelectOption
              value={String(c.id)}
              key={c.id}
              disabled={invalid || (!batch && missing.length > 0)}
            >
              {c.name} · {formatTimestamp(c.not_after)}
              {isStaging(c) && ' · ' + t('cert.staging')}
              {status !== 'valid' && ' · ' + t(certificateLabels[status])}
              {missing.length > 0 && ' · ' + t('cert.mismatch')}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </div>
      {!batch && !!current?.missing.length && (
        <p role="alert" className="text-xs text-destructive wrap-anywhere">
          {t('cert.mismatch')} · {current.missing.join(', ')}
        </p>
      )}
      {staging && (
        <p role="alert" className="text-xs text-destructive">
          {t('cert.stagingHint')}
        </p>
      )}
      {certificate && (
        <div className="flex items-center justify-between rounded-md border border-border bg-muted/35 px-3 py-2">
          <span className="text-xs font-medium text-foreground">{t('web.redirect')}</span>
          <Switch aria-label={t('web.redirect')} checked={redirect} onCheckedChange={setRedirect} />
        </div>
      )}
    </>
  );
}
