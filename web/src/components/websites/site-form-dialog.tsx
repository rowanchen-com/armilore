import { useId, useRef, useState } from 'react';
import { toast } from 'sonner';

import { CollapsibleSection, FormField, FormSection } from '@/components/common/form-section';
import { SiteChangeReview } from './site-change-review';
import { SiteRewriteSelect } from './site-rewrite-select';
import { boundNames } from './redirects';
import { SiteDatabaseResult } from './site-database-result';
import { AsyncButton } from '@/components/common/async-button';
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
import { SiteTypeField } from './site-type-field';
import { validIndexes, validRunDir, validUpstream } from './site-validation';
import { SiteCertificateFields } from './site-certificate-fields';
import { useConfirm } from '@/hooks/use-confirm';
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
  const confirm = useConfirm();
  const fieldId = useId();
  const submitButton = useRef<HTMLButtonElement>(null);
  const [dirty, setDirty] = useState(false);
  const spec = editing?.spec;

  const address = useSiteAddress(certs, elapsed, editing);
  const domain = address.primary;
  const [name, setName] = useState<string | undefined>(
    editing && editing.name !== editing.primary_domain ? editing.name : undefined,
  );
  const siteName = name?.trim() || domain;
  const longName = Array.from(siteName).length > 100;
  const [group, setGroup] = useState<number>();
  const [remark, setRemark] = useState(editing?.remark || '');
  const [runDir, setRunDir] = useState(spec?.run_dir || '');
  const [advanced, setAdvanced] = useState(!!editing);
  const [documents, setDocuments] = useState<Record<string, { indexes: string; rewrite: string }>>(
    () =>
      editing
        ? {
            [editing.site_type]: {
              indexes: spec?.indexes || '',
              rewrite: spec?.rewrite || (editing.site_type === 'static' ? 'spa' : 'none'),
            },
          }
        : {},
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
  const { indexes, rewrite } = documents[siteType] ?? { indexes: '', rewrite: 'none' };
  function setDocumentOptions(patch: Partial<{ indexes: string; rewrite: string }>) {
    setDocuments((current) => ({ ...current, [siteType]: { indexes, rewrite, ...patch } }));
  }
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
  const badRunDir = siteType !== 'proxy' && !validRunDir(runDir.trim());
  const badIndexes = siteType !== 'proxy' && !validIndexes(indexes.trim());
  const badProxy = siteType === 'proxy' && !!proxyPass.trim() && !validUpstream(proxyPass.trim());
  const canSave =
    !badRunDir &&
    !badIndexes &&
    !badProxy &&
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

  async function requestClose() {
    if (saving) return;
    if (review) {
      setReview(undefined);
      return;
    }
    if (dirty) {
      const ok = await confirm({
        title: t('fs.discard'),
        confirmText: t('common.confirm'),
        destructive: true,
      });
      if (!ok) return;
    }
    onClose();
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) void requestClose();
      }}
    >
      <DialogContent drawer showCloseButton={!saving} aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>{editing ? t('web.editSite') : t('web.addSite')}</DialogTitle>
        </DialogHeader>
        <form
          className="flex min-h-0 flex-1 flex-col"
          onChangeCapture={() => setDirty(true)}
          onInputCapture={() => setDirty(true)}
          onSubmit={(event) => {
            event.preventDefault();
            submitButton.current?.click();
          }}
        >
          {review && (
            <DialogBody className="flex flex-col">
              <SiteChangeReview review={review} />
            </DialogBody>
          )}
          <DialogBody hidden={!!review}>
            <fieldset disabled={saving} className="min-w-0 space-y-4">
              <div className="space-y-3">
                <SiteTypeField value={siteType} onChange={setSiteType} />
                <SiteEngineField environment={environment} />
              </div>

              <FormSection>
                <SiteDomainFields {...address.names} autoFocus />
                {removedSource && (
                  <p role="alert" className="text-xs text-destructive">
                    {t('redir.removeSource')}
                  </p>
                )}
                {siteType === 'php' && (
                  <SiteRuntimeField environment={environment} editing={editing} />
                )}
                {siteType === 'proxy' ? (
                  <FormField
                    label={t('web.upstream')}
                    htmlFor={fieldId + '-upstream'}
                    required
                    error={badProxy ? t('web.invalidUpstream') : undefined}
                    errorId={fieldId + '-url-error'}
                  >
                    <Input
                      id={fieldId + '-upstream'}
                      value={proxyPass}
                      required
                      inputMode="url"
                      autoComplete="off"
                      spellCheck={false}
                      placeholder="http://127.0.0.1:3000"
                      onChange={(e) => setProxyPass(e.target.value)}
                      aria-invalid={badProxy}
                      aria-describedby={badProxy ? fieldId + '-url-error' : undefined}
                    />
                  </FormField>
                ) : !editing ? (
                  <SiteDirectoryField environment={environment} domain={domain} />
                ) : (
                  <FormField label={t('siteLink.root')}>
                    <code className="block rounded-md border border-border/70 bg-card px-3 py-2 font-mono text-xs wrap-anywhere text-foreground">
                      {editing.spec?.root ||
                        editing.document_root ||
                        (environment.prefix ?? '') + domain}
                    </code>
                  </FormField>
                )}
                {detaching && spec?.project && (
                  <p className="text-xs text-muted-foreground" role="status">
                    {t('project.detach', { name: spec.project.name })}
                  </p>
                )}
                <div
                  className={
                    !editing && groups.length > 0
                      ? 'grid items-start gap-4 sm:grid-cols-2'
                      : undefined
                  }
                >
                  <FormField
                    label={t('web.siteName')}
                    htmlFor={fieldId + '-name'}
                    error={longName ? t('web.siteNameLength') : undefined}
                    errorId={fieldId + '-name-error'}
                    extra={
                      name !== undefined ? (
                        <Button
                          type="button"
                          variant="link"
                          className="h-auto px-0 text-xs"
                          onClick={() => setName(undefined)}
                        >
                          {t('web.followDomain')}
                        </Button>
                      ) : undefined
                    }
                  >
                    <Input
                      id={fieldId + '-name'}
                      value={name ?? domain}
                      placeholder="example.com"
                      aria-invalid={longName}
                      aria-describedby={longName ? fieldId + '-name-error' : undefined}
                      onChange={(e) => setName(e.target.value)}
                      onBlur={() => {
                        if (!name?.trim()) setName(undefined);
                      }}
                    />
                  </FormField>
                  {!editing && groups.length > 0 && (
                    <FormField label={t('siteGroup.title')}>
                      <GroupSelect groups={groups} value={group ?? newGroup} onChange={setGroup} />
                    </FormField>
                  )}
                </div>
                <FormField label={t('web.remark')} htmlFor={fieldId + '-remark'}>
                  <Input
                    id={fieldId + '-remark'}
                    value={remark}
                    maxLength={2000}
                    onChange={(e) => setRemark(e.target.value)}
                  />
                </FormField>
              </FormSection>

              <FormSection>
                <SiteDatabaseFields
                  draft={database}
                  domain={domain}
                  allowCreate={!editing && !!engines}
                  onChange={setDatabase}
                />
              </FormSection>

              <FormSection>
                <div className="min-w-0 space-y-3">
                  <SiteCertificateFields {...address.tls} />
                </div>
              </FormSection>

              {siteType !== 'proxy' && (
                <CollapsibleSection
                  title={t('apps.advanced')}
                  summary={
                    badRunDir || badIndexes ? (
                      <span className="text-destructive">
                        {t(badRunDir ? 'web.invalidRunDir' : 'web.invalidIndexes')}
                      </span>
                    ) : undefined
                  }
                  open={advanced}
                  onToggle={setAdvanced}
                >
                  <div className="grid min-w-0 items-start gap-4 sm:grid-cols-2">
                    <FormField
                      label={t('web.runDir')}
                      htmlFor={fieldId + '-rundir'}
                      error={badRunDir ? t('web.invalidRunDir') : undefined}
                      errorId={fieldId + '-dir-error'}
                    >
                      <Input
                        id={fieldId + '-rundir'}
                        placeholder={t('siteLink.root')}
                        value={runDir}
                        spellCheck={false}
                        aria-invalid={badRunDir}
                        aria-describedby={badRunDir ? fieldId + '-dir-error' : undefined}
                        onChange={(e) => setRunDir(e.target.value)}
                      />
                    </FormField>
                    <FormField
                      label={t('web.indexes')}
                      htmlFor={fieldId + '-indexes'}
                      error={badIndexes ? t('web.invalidIndexes') : undefined}
                      errorId={fieldId + '-index-error'}
                    >
                      <Input
                        id={fieldId + '-indexes'}
                        placeholder={
                          siteType === 'php' ? 'index.php index.html' : 'index.html index.htm'
                        }
                        value={indexes}
                        spellCheck={false}
                        aria-invalid={badIndexes}
                        aria-describedby={badIndexes ? fieldId + '-index-error' : undefined}
                        onChange={(e) => setDocumentOptions({ indexes: e.target.value })}
                      />
                    </FormField>
                  </div>
                  <SiteRewriteSelect
                    kind={siteType}
                    value={rewrite}
                    label={t('web.rewrite')}
                    onChange={(rewrite) => setDocumentOptions({ rewrite })}
                  />
                </CollapsibleSection>
              )}
            </fieldset>
          </DialogBody>
          <DialogFooter className="bg-muted/20">
          {saveError && (
            <p
              role="alert"
              className="max-h-24 w-full overflow-auto text-sm text-destructive wrap-anywhere"
            >
              {saveError}
            </p>
          )}
          <Button
            type="button"
            variant="outline"
            onClick={() => void requestClose()}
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
            ref={submitButton}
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
                  : t('web.addSite')}
          </AsyncButton>
        </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
