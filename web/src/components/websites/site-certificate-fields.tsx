import { useId } from 'react';
import { Link } from 'react-router';
import { ArrowSquareOut, ArrowsClockwise } from '@phosphor-icons/react';
import { AsyncButton } from '@/components/common/async-button';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Switch } from '@/components/ui/switch';
import { useI18n } from '@/hooks/use-i18n';
import { formatTimestamp } from '@/lib/format';
import { certificateLabels, isStaging, type siteCertificate } from './certificate';

type Props = {
  selection: ReturnType<typeof siteCertificate>;
  certificate: string;
  setCertificate: (value: string) => void;
  redirect: boolean;
  setRedirect: (value: boolean) => void;
} & (
  | { batch: true }
  | {
      batch?: false;
      source: string;
      sources: Map<string, string>;
      selectSource: (value: string) => void;
      https: boolean;
      locked?: boolean;
      hasHttp?: boolean;
      setHttps: (enabled: boolean) => void;
      refresh: () => Promise<void>;
    }
);

export function SiteCertificateFields(props: Props) {
  const { selection, certificate, setCertificate, redirect, setRedirect, batch } = props;
  const { t } = useI18n();
  const fieldId = useId();
  const { current, staging, choices } = selection;
  const enabled = batch || props.https;
  const automatic = certificate === 'auto';
  return (
    <>
      {!batch && (
        <label className="flex min-h-control cursor-pointer items-center justify-between gap-3 text-sm font-medium">
          {t('web.enableHttps')}
          <Switch
            aria-label={t('web.enableHttps')}
            checked={props.https}
            disabled={props.locked}
            onCheckedChange={(next) => {
              props.setHttps(next);
              if (!next) setRedirect(false);
            }}
          />
        </label>
      )}
      {!batch && props.locked && (
        <p role="status" className="text-xs text-muted-foreground">
          {t('web.https443')}
        </p>
      )}
      {enabled && (
        <>
          {!batch && (props.sources.size > 0 || props.source) && (
            <div className="space-y-1.5">
              <Label htmlFor={fieldId + '-source'}>
                {t('web.certSource')} · {t('acme.accounts')}
              </Label>
              <NativeSelect
                id={fieldId + '-source'}
                value={props.source}
                onChange={(event) => props.selectSource(event.target.value)}
              >
                <NativeSelectOption value="">{t('cert.allSources')}</NativeSelectOption>
                {props.source && !props.sources.has(props.source) && (
                  <NativeSelectOption value={props.source} disabled>
                    {t('cert.noMatch')}
                  </NativeSelectOption>
                )}
                {[...props.sources].map(([value, label]) => (
                  <NativeSelectOption key={value} value={value}>
                    {label}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </div>
          )}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor={`${fieldId}-cert`}>{t('web.cert')}</Label>
              {!batch && (
                <div className="flex items-center gap-2">
                  <Link
                    className="inline-flex items-center gap-1 text-xs text-(--link) hover:underline"
                    target="_blank"
                    rel="noopener noreferrer"
                    to="/websites?tab=certs"
                  >
                    {t('web.certs')} <ArrowSquareOut className="size-3.5" />
                  </Link>
                  <AsyncButton
                    size="icon-xs"
                    variant="ghost"
                    aria-label={t('common.refresh') + ' · ' + t('web.certs')}
                    title={t('common.refresh')}
                    onClick={props.refresh}
                  >
                    <ArrowsClockwise />
                  </AsyncButton>
                </div>
              )}
            </div>
            <NativeSelect
              id={`${fieldId}-cert`}
              value={certificate}
              onChange={(e) => {
                setCertificate(e.target.value);
                if (!e.target.value) setRedirect(false);
              }}
            >
              {batch || props.source === 'manual' || props.source === 'self_signed' ? (
                <NativeSelectOption value="">{t('web.cert')}</NativeSelectOption>
              ) : (
                <NativeSelectOption value="auto">
                  {t('web.autoCertificate')}
                  {automatic &&
                    current &&
                    ` · ${current.c.name} · ${formatTimestamp(current.c.not_after)}`}
                </NativeSelectOption>
              )}
              {certificate && !automatic && !current && (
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
          {automatic && !current && (
            <p role="status" className="text-xs text-muted-foreground">
              {t('web.noMatchingCertificate')}
            </p>
          )}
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
          {current && (batch || props.hasHttp !== false) && (
            <label className="flex min-h-control cursor-pointer items-center justify-between gap-3 rounded-md border border-border/80 bg-card px-3 py-2 text-sm select-none">
              <span className="font-medium text-foreground">{t('web.redirect')}</span>
              <Switch
                aria-label={t('web.redirect')}
                checked={redirect}
                onCheckedChange={setRedirect}
              />
            </label>
          )}
        </>
      )}
    </>
  );
}
