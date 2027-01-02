import { useEffect, useState } from 'react';
import { ArrowRight } from '@phosphor-icons/react';
import { Link, useNavigate } from 'react-router';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/common/async-button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { useCertificateElapsed } from '@/components/certificates/certificate';
import { SiteCertificateFields } from '@/components/websites/site-certificate-fields';
import { SiteChangeReview } from '@/components/websites/site-change-review';
import { SiteDomainFields } from '@/components/websites/site-domain-fields';
import { SiteEngineField } from '@/components/websites/site-environment-fields';
import { useSiteAddress } from '@/components/websites/use-site-address';
import { useSiteEnvironment } from '@/components/websites/use-site-environment';
import type { ApplyResponse, CertItem, SiteReview, Website } from '@/components/websites/types';
import { useI18n } from '@/hooks/use-i18n';
import { api, apiRequest, errorMessage } from '@/lib/api';
import type { DaemonItem, ProjectSite } from '@/lib/daemon-types';

export interface Publication {
  item: DaemonItem;
  rollback?: { site: ProjectSite; current: DaemonItem };
}

interface Props extends Publication {
  onClose: () => void;
  onSaved: () => Promise<void>;
}

function switchRequest(item: DaemonItem, site: Pick<ProjectSite, 'id' | 'revision' | 'domain'>) {
  return {
    project: { name: item.name, revision: item.revision },
    name: item.name,
    primary_domain: site.domain,
    site_type: 'proxy',
    id: site.id,
    revision: site.revision,
  };
}

export function ProjectPublish({ item, rollback, onClose, onSaved }: Props) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const [sites, setSites] = useState<Website[]>();
  const [loadError, setLoadError] = useState('');
  const [selection, setSelection] = useState('');
  const [certs, setCerts] = useState<{ items: CertItem[]; loaded: number }>();
  const [certError, setCertError] = useState('');
  const [reload, setReload] = useState(0);
  const elapsed = useCertificateElapsed(certs?.loaded ?? 0);
  const address = useSiteAddress(certs?.items ?? [], elapsed ?? 0);
  const [review, setReview] = useState<SiteReview>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [reserved, setReserved] = useState(false);
  const site = sites?.find((s) => String(s.id) === selection);
  const creating = !selection && !rollback;
  const destination = rollback?.site.domain ?? site?.primary_domain ?? address.primary;
  const websiteLink = '/websites?' + new URLSearchParams({ domain: destination });
  const environment = useSiteEnvironment(false, undefined, creating);
  const target = 'http://127.0.0.1:' + item.project?.settings.port;
  const upstream = rollback
    ? 'http://127.0.0.1:' + rollback.current.project?.settings.port
    : site?.spec?.proxy_pass;
  const origin = item.project?.origin;
  const returning = !!rollback || (!!site && site.spec?.previous_project?.id === item.project?.id);

  useEffect(() => {
    if (!creating || certs) return;
    const controller = new AbortController();
    apiRequest<CertItem[]>('/certificates', { signal: controller.signal })
      .then((items) => {
        if (controller.signal.aborted) return;
        setCerts({ items, loaded: Date.now() });
        setCertError('');
      })
      .catch((e: unknown) => {
        if (!controller.signal.aborted) setCertError(errorMessage(e));
      });
    return () => controller.abort();
  }, [creating, certs, reload]);

  useEffect(() => {
    const controller = new AbortController();
    if (rollback) {
      apiRequest<SiteReview>('/websites/review', {
        signal: controller.signal,
        method: 'POST',
        body: JSON.stringify(switchRequest(item, rollback.site)),
      })
        .then((value) => {
          if (!controller.signal.aborted) setReview(value);
        })
        .catch((e: unknown) => {
          if (!controller.signal.aborted) setError(errorMessage(e));
        });
      return () => controller.abort();
    }
    apiRequest<Website[]>('/websites', { signal: controller.signal })
      .then((list) => {
        if (controller.signal.aborted) return;
        setSites(
          list
            .filter(
              (s) =>
                s.site_type === 'proxy' &&
                s.enabled &&
                !s.custom_config &&
                !s.spec?.maintenance?.enabled &&
                s.spec?.project?.id !== item.project?.id &&
                s.applied_at > 0,
            )
            .sort((a, b) =>
              origin
                ? Number(b.spec?.project?.id === origin.id) -
                  Number(a.spec?.project?.id === origin.id)
                : 0,
            ),
        );
      })
      .catch((e: unknown) => {
        if (!controller.signal.aborted) setLoadError(errorMessage(e));
      });
    return () => controller.abort();
  }, [item, rollback, origin]);

  async function publish() {
    const existing =
      rollback?.site ??
      (site && { id: site.id, revision: site.revision, domain: site.primary_domain });
    const data = {
      ...(existing
        ? switchRequest(item, existing)
        : {
            project: { name: item.name, revision: item.revision },
            primary_domain: destination,
            name: item.name,
            site_type: 'proxy',
            spec: address.spec,
            provider: environment.engine?.package,
            provider_install_id: environment.engine?.install_id,
          }),
      config_revision: review?.config_revision,
      plan_revision: review?.plan.revision,
    };
    setBusy(true);
    setError('');
    try {
      if (existing && !review) {
        setReview(await api.post<SiteReview>('/websites/review', data));
        return;
      }
      const result = await api.post<ApplyResponse>('/websites', data);
      if (!result.applied) {
        setReserved(true);
        setError(t('web.savedApplyFailed') + result.apply_error);
      } else {
        toast.success(t('web.applySuccess') + ' · ' + destination, {
          action: { label: t('web.sites'), onClick: () => void navigate(websiteLink) },
        });
        onClose();
      }
      await onSaved();
    } catch (e) {
      setReview(undefined);
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent className={review ? 'max-w-4xl' : 'max-w-[600px]'} showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>
            {rollback
              ? t('project.restoreTo', { name: item.name })
              : t('project.publish') + ' · ' + item.name}
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          {rollback && !review && !error && <p role="status">{t('common.loading')}</p>}
          {!rollback && !review && !reserved && (
            <fieldset className="grid min-w-0 gap-3" disabled={busy}>
              <label className="grid min-w-0 gap-1.5 text-sm">
                {t('project.destination')}
                <NativeSelect
                  value={selection}
                  onChange={(e) => {
                    setSelection(e.target.value);
                    setError('');
                  }}
                >
                  <NativeSelectOption value="">{t('web.addSite')}</NativeSelectOption>
                  {!sites && !loadError && (
                    <NativeSelectOption disabled>{t('common.loading')}</NativeSelectOption>
                  )}
                  {sites?.map((s) => (
                    <NativeSelectOption value={s.id} key={s.id}>
                      {s.primary_domain} · {s.spec?.project?.name && s.spec.project.name + ' · '}
                      {s.spec?.previous_project?.id === item.project?.id
                        ? t('project.return')
                        : t('project.switch')}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </label>
              {loadError && (
                <p role="alert" className="text-sm text-destructive">
                  {loadError}
                </p>
              )}
              {site ? (
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {t('project.switchHint')}
                </p>
              ) : (
                <>
                  <SiteDomainFields {...address.names} placeholder="api.example.com" />
                  <SiteEngineField environment={environment} />
                  {certs ? (
                    <SiteCertificateFields
                      {...address.tls}
                      refresh={async () => {
                        const items = await apiRequest<CertItem[]>('/certificates');
                        setCerts({ items, loaded: Date.now() });
                      }}
                    />
                  ) : certError ? (
                    <div
                      role="alert"
                      className="flex flex-wrap items-center gap-2 text-xs text-destructive"
                    >
                      <span className="wrap-anywhere">
                        {t('web.cert')} · {certError}
                      </span>
                      <Button
                        variant="outline"
                        size="xs"
                        onClick={() => {
                          setCertError('');
                          setReload((i) => i + 1);
                        }}
                      >
                        {t('common.refresh')}
                      </Button>
                    </div>
                  ) : (
                    <p role="status" className="text-xs text-muted-foreground">
                      {t('web.cert')} · {t('common.loading')}
                    </p>
                  )}
                </>
              )}
            </fieldset>
          )}
          <div className="flex flex-wrap items-center gap-2 rounded-md bg-muted/60 px-3 py-2 font-mono text-xs break-all">
            <span>{destination || t('web.domain')}</span>
            {upstream && <s className="text-muted-foreground">{upstream}</s>}
            <ArrowRight className="size-4" aria-hidden />
            <span>{target}</span>
          </div>
          {!review && site?.spec?.aliases?.length ? (
            <p className="text-xs break-all text-muted-foreground">
              {site.spec.aliases.join(' · ')}
            </p>
          ) : null}
          {rollback && <p className="text-xs text-muted-foreground">{t('project.switchHint')}</p>}
          {review && <SiteChangeReview review={review} />}
          {error && (
            <Alert role="alert" variant="destructive">
              <AlertDescription className="break-all">{error}</AlertDescription>
            </Alert>
          )}
        </div>
        <DialogFooter>
          <Button
            disabled={busy}
            variant="outline"
            onClick={() => (review && !rollback ? setReview(undefined) : onClose())}
          >
            {t(
              review && !rollback ? 'siteReview.back' : reserved ? 'common.close' : 'common.cancel',
            )}
          </Button>
          {reserved ? (
            <Button asChild>
              <Link to={websiteLink}>{t('web.sites')}</Link>
            </Button>
          ) : (
            <AsyncButton
              disabled={
                busy ||
                !destination ||
                (rollback
                  ? !review
                  : selection
                    ? !site
                    : !address.valid || !environment.engineReady() || (!certs && !certError))
              }
              confirm={creating ? address.confirmStaging : undefined}
              onClick={publish}
            >
              {t(
                site || rollback
                  ? review
                    ? returning
                      ? 'project.return'
                      : 'project.switch'
                    : 'siteReview.open'
                  : 'project.publish',
              )}
            </AsyncButton>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
