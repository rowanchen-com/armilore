import { useId, useState } from 'react';
import { toast } from 'sonner';

import { SiteChangeReview } from './site-change-review';
import { SiteRewriteSelect } from './site-rewrite-select';
import { boundNames } from './redirects';
import { SiteDatabaseResult } from './site-database-result';
import { AsyncButton } from '@/components/common/async-button';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { SiteCertificateFields } from './site-certificate-fields';
import { useI18n } from '@/hooks/use-i18n';
import { api, ApiRequestError, errorMessage } from '@/lib/api';
import { useSiteAddress } from './use-site-address';
import { SiteDomainFields } from './site-domain-fields';
import { databaseRequest, type SiteDatabase } from './site-database';
import { SiteDatabaseFields } from './site-database-fields';
import { SiteDirectoryField, SiteEngineField, SiteRuntimeField } from './site-environment-fields';
import { useSiteEnvironment } from './use-site-environment';
import { GroupSelect } from './site-groups';
import type { ApplyResponse, CertItem, SiteGroup, SiteReview, Website } from './types';

interface SiteFormDialogProps {
  groups: SiteGroup[];
  newGroup: number;
  open: boolean;
  editing?: Website;
  initialProxyPort?: number;
  certs: CertItem[];
  elapsed: number;
  onClose: () => void;
  onSaved: () => Promise<void>;
}

export function SiteFormDialog(props: SiteFormDialogProps) {
  if (!props.open) return null;
  const formKey = props.editing
    ? `edit-${props.editing.id}`
    : props.initialProxyPort
      ? `proxy-${props.initialProxyPort}`
      : 'new';
  return <SiteFormDialogBody key={formKey} {...props} />;
}

function SiteFormDialogBody({
  groups,
  newGroup,
  editing,
  initialProxyPort,
  certs,
  elapsed,
  onClose,
  onSaved,
}: SiteFormDialogProps) {
  const { t } = useI18n();
  const fieldId = useId();
  const spec = editing?.spec;

  const address = useSiteAddress(certs, elapsed, editing);
  const domain = address.primary;
  const [name, setName] = useState(
    editing && editing.name !== editing.primary_domain ? editing.name : '',
  );
  const siteName = name.trim() || domain;
  const longName = Array.from(siteName).length > 100;
  const [group, setGroup] = useState<number>();
  const [remark, setRemark] = useState(editing?.remark || '');
  const [runDir, setRunDir] = useState(spec?.run_dir || '');
  const [indexes, setIndexes] = useState(spec?.indexes || '');
  const [rewrite, setRewrite] = useState(
    spec?.rewrite || (editing?.site_type === 'static' ? 'spa' : 'none'),
  );
  const [database, setDatabase] = useState<SiteDatabase>(
    spec?.database ? { mode: 'existing', ...spec.database } : null,
  );
  const db = databaseRequest(database, domain);
  const [result, setResult] = useState<ApplyResponse>();
  const [review, setReview] = useState<SiteReview>();
  const [saveError, setSaveError] = useState('');
  const [siteType, setSiteType] = useState(
    editing?.site_type || (initialProxyPort ? 'proxy' : 'static'),
  );
  const [proxyPass, setProxyPass] = useState(
    spec?.proxy_pass ?? (initialProxyPort ? `http://127.0.0.1:${initialProxyPort}` : ''),
  );
  const detaching = spec?.project && (siteType !== 'proxy' || proxyPass.trim() !== spec.proxy_pass);
  const bound = boundNames(domain, address.spec.aliases);
  const removedSource = spec?.redirects?.some(
    (rule) =>
      rule.enabled && rule.kind === 'domain' && rule.domains.some((host) => !bound.includes(host)),
  );
  const environment = useSiteEnvironment(
    siteType === 'php',
    spec?.php,
    true,
    editing,
    spec?.fastcgi_pool,
    domain,
  );
  const { engines, php, pool } = environment;
  const [saving, setSaving] = useState(false);
  const missingPhp =
    siteType === 'php' &&
    (!php ||
      (!(
        (editing?.enabled === false || spec?.maintenance?.enabled) &&
        php === spec?.php &&
        pool === (spec.fastcgi_pool ?? '')
      ) &&
        !environment.runtimeReady));
  const canSave =
    address.valid &&
    !longName &&
    !removedSource &&
    db.valid &&
    environment.engineReady() &&
    (siteType === 'proxy' || !!editing || environment.validDirectory) &&
    !missingPhp &&
    (siteType !== 'proxy' || !!proxyPass.trim());
  async function handleSubmit(reviewOnly = false) {
    if (saving || !canSave || result) return;
    setSaveError('');
    setSaving(true);
    try {
      const payload = {
        id: editing?.id,
        group_id: editing ? undefined : (group ?? newGroup),
        revision: editing?.revision,
        regenerate: review?.manual ?? false,
        plan_revision: review?.plan.revision,
        config_revision: review?.config_revision,
        name: siteName,
        remark,
        primary_domain: domain,
        provider: editing?.provider ?? environment.engine?.package,
        provider_install_id: environment.engine?.install_id,
        site_type: siteType,
        enabled: editing?.enabled ?? true,
        create_database: db.create_database,
        spec: {
          ...editing?.spec,
          root: editing
            ? editing.spec?.root
            : siteType === 'proxy'
              ? undefined
              : environment.newRoot,
          database: db.database,
          ...address.spec,
          proxy_pass: siteType === 'proxy' ? proxyPass.trim() : undefined,
          run_dir: siteType === 'proxy' ? '' : runDir.trim(),
          indexes: siteType === 'proxy' ? '' : indexes.trim(),
          rewrite: siteType === 'proxy' ? 'none' : rewrite,
          php: siteType === 'php' ? php : '',
          fastcgi_pool: siteType === 'php' ? pool || undefined : undefined,
        },
      };
      if (editing && !review && (reviewOnly || editing.custom_config || detaching)) {
        setReview(await api.post<SiteReview>('/websites/review', payload));
        return;
      }
      const res = await api.post<ApplyResponse>('/websites', payload);
      if (res.database_created && db.create_database) {
        setResult(res);
        await onSaved();
        return;
      }
      if (res.applied) {
        toast.success(t('web.applySuccess'));
      } else {
        toast.error(t('web.savedApplyFailed') + (res.apply_error || ''));
      }
      onClose();
      await onSaved();
    } catch (err) {
      setReview(undefined);
      setSaveError(
        editing && err instanceof ApiRequestError && err.status === 409
          ? t('siteReview.conflict')
          : t(reviewOnly ? 'siteReview.failed' : 'web.saveFailed') + ' · ' + errorMessage(err),
      );
      if (!reviewOnly) await onSaved();
    } finally {
      setSaving(false);
    }
  }

  if (result && db.create_database)
    return (
      <SiteDatabaseResult
        domain={domain}
        result={result}
        request={db.create_database}
        onClose={onClose}
      />
    );

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) {
          if (review) setReview(undefined);
          else onClose();
        }
      }}
    >
      <DialogContent
        showCloseButton={!saving}
        className={
          review
            ? 'flex max-h-[90dvh] max-w-3xl flex-col'
            : 'max-h-[90dvh] max-w-3xl overflow-y-auto'
        }
      >
        <DialogHeader>
          <DialogTitle>{editing ? t('web.editSite') : t('web.addSite')}</DialogTitle>
        </DialogHeader>
        {review && <SiteChangeReview review={review} />}
        <fieldset hidden={!!review} disabled={saving} className="min-w-0 space-y-5">
          <SiteDomainFields {...address.names} />
          {removedSource && (
            <p role="alert" className="text-xs text-destructive">
              {t('redir.removeSource')}
            </p>
          )}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <SiteEngineField environment={environment} />
            <div className="space-y-1.5">
              <Label
                htmlFor={`${fieldId}-type`}
                className="text-xs font-medium text-subtle-foreground"
              >
                {t('web.type')}
              </Label>
              <NativeSelect
                id={`${fieldId}-type`}
                value={siteType}
                onChange={(e) => {
                  setSiteType(e.target.value);
                  setRewrite('none');
                  setIndexes('');
                }}
              >
                <NativeSelectOption value="static">{t('web.typeStatic')}</NativeSelectOption>
                <NativeSelectOption value="php">PHP-FPM</NativeSelectOption>
                <NativeSelectOption value="proxy">{t('web.typeProxy')}</NativeSelectOption>
              </NativeSelect>
            </div>
          </div>
          <div className={!editing && groups.length > 0 ? 'grid gap-3 sm:grid-cols-2' : undefined}>
            <label className="grid min-w-0 gap-1.5 text-sm font-medium text-subtle-foreground">
              {t('web.siteName')}
              <Input
                value={name}
                placeholder={domain || 'example.com'}
                aria-invalid={longName}
                onChange={(e) => setName(e.target.value)}
              />
              {longName && <span className="text-destructive">{t('web.siteNameLength')}</span>}
            </label>
            {!editing && groups.length > 0 && (
              <label className="grid min-w-0 gap-1.5 text-sm font-medium text-subtle-foreground">
                {t('siteGroup.title')}
                <GroupSelect groups={groups} value={group ?? newGroup} onChange={setGroup} />
              </label>
            )}
          </div>
          {siteType === 'php' && <SiteRuntimeField environment={environment} editing={editing} />}
          {!editing && siteType !== 'proxy' && (
            <SiteDirectoryField environment={environment} domain={domain} />
          )}
          <SiteDatabaseFields
            draft={database}
            domain={domain}
            allowCreate={!editing && !!engines}
            onChange={setDatabase}
          />
          {siteType !== 'proxy' && (
            <>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label
                    htmlFor={`${fieldId}-rundir`}
                    className="text-sm font-medium text-subtle-foreground"
                  >
                    {t('web.runDir')}
                  </Label>
                  <Input
                    id={`${fieldId}-rundir`}
                    placeholder="public"
                    value={runDir}
                    onChange={(e) => setRunDir(e.target.value)}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label
                    htmlFor={`${fieldId}-indexes`}
                    className="text-sm font-medium text-subtle-foreground"
                  >
                    {t('web.indexes')}
                  </Label>
                  <Input
                    id={`${fieldId}-indexes`}
                    placeholder={
                      siteType === 'php' ? 'index.php index.html' : 'index.html index.htm'
                    }
                    value={indexes}
                    onChange={(e) => setIndexes(e.target.value)}
                  />
                </div>
              </div>
              <SiteRewriteSelect
                kind={siteType}
                value={rewrite}
                label={t('web.rewrite')}
                onChange={setRewrite}
              />
            </>
          )}
          {siteType === 'proxy' && (
            <div className="space-y-1.5">
              <Label
                htmlFor={`${fieldId}-upstream`}
                className="text-sm font-medium text-subtle-foreground"
              >
                {t('web.upstream')}
              </Label>
              <Input
                id={`${fieldId}-upstream`}
                value={proxyPass}
                placeholder="http://127.0.0.1:3000"
                onChange={(e) => setProxyPass(e.target.value)}
              />
            </div>
          )}
          {detaching && spec?.project && (
            <p className="text-sm text-muted-foreground" role="status">
              {t('project.detach', { name: spec.project.name })}
            </p>
          )}
          <SiteCertificateFields {...address.tls} />
          <div className="space-y-1.5">
            <Label
              htmlFor={`${fieldId}-remark`}
              className="text-xs font-medium text-subtle-foreground"
            >
              {t('web.remark')}
            </Label>
            <Input
              id={`${fieldId}-remark`}
              value={remark}
              maxLength={2000}
              onChange={(e) => setRemark(e.target.value)}
            />
          </div>
        </fieldset>
        {saveError && (
          <p role="alert" className="text-sm text-destructive wrap-anywhere">
            {saveError}
          </p>
        )}
        <DialogFooter>
          <Button
            variant="outline"
            onClick={review ? () => setReview(undefined) : onClose}
            disabled={saving}
          >
            {t(review ? 'siteReview.back' : 'common.cancel')}
          </Button>
          {editing && !review && !editing.custom_config && !detaching && (
            <AsyncButton
              variant="outline"
              disabled={saving || !canSave}
              onClick={() => handleSubmit(true)}
            >
              {t('siteReview.open')}
            </AsyncButton>
          )}
          <AsyncButton
            variant={review?.manual ? 'destructive' : 'default'}
            disabled={saving || !canSave}
            confirm={
              (!editing?.custom_config && !detaching) || review ? address.confirmStaging : undefined
            }
            onClick={() => handleSubmit()}
          >
            {review
              ? t(review.manual ? 'siteReview.overwrite' : 'wb.saveAndApply')
              : editing?.custom_config || detaching
                ? t('siteReview.open')
                : editing
                  ? t('common.save')
                  : t('common.create')}
          </AsyncButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
