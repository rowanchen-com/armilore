import { useId } from 'react';
import { CollapsibleSection, FormField, FormSection } from '@/components/common/form-section';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { useI18n } from '@/hooks/use-i18n';
import { SiteCertificateFields } from './site-certificate-fields';
import { SiteDatabaseFields } from './site-database-fields';
import { SiteDeploymentField } from './site-deployment-field';
import { SiteDomainFields } from './site-domain-fields';
import { SiteDirectoryField, SiteEngineField, SiteRuntimeField } from './site-environment-fields';
import { GroupSelect } from './site-groups';
import { SiteProxyField } from './site-proxy-field';
import { SiteRewriteSelect } from './site-rewrite-select';
import { SiteStreamField } from './site-stream-field';
import { SiteSubsiteField } from './site-subsite-field';
import { SiteTypeField } from './site-type-field';
import type { SiteGroup } from './types';
import type { useSiteForm } from './use-site-form';

type Fields = ReturnType<typeof useSiteForm>['fields'];

interface Props {
  fields: Fields;
  groups: SiteGroup[];
  onDirty: () => void;
  onSaved: () => Promise<void>;
}

export function SiteFormFields({ fields, groups, onDirty, onSaved }: Props) {
  const { t } = useI18n();
  const fieldId = useId();
  const {
    editing,
    siteType,
    setSiteType,
    environment,
    address,
    domain,
    removedSource,
    hasDocuments,
    initializePages,
    setInitializePages,
    database,
    setDatabase,
    ipv6,
    setIpv6,
  } = fields;
  const { projectMode, setProjectMode, projectSite, selectedProject, setSelectedProject } =
    fields.runtime;
  const {
    targetOptions,
    targetUnavailable,
    unchangedApp,
    deploymentUrl,
    deploymentTargetKey,
    setDeploymentTargetKey,
    setDeploymentUrl,
  } = fields.deployment;
  const { proxyPass, fromContainer, setProxyPass, badProxy, detaching } = fields.proxy;
  const { name, setName, longName, group, setGroup, remark, setRemark } = fields.identity;
  const spec = editing?.spec;
  return (
    <>
      <div className="space-y-3">
        {!editing && <SiteTypeField value={siteType} onChange={setSiteType} />}
        <SiteEngineField environment={environment} />
      </div>

      <FormSection>
        {siteType === 'stream' ? (
          <SiteStreamField {...fields.stream} />
        ) : (
          <SiteDomainFields
            {...address.names}
            showFirewall={!editing && !address.loopback}
            autoFocus
            onBatchApply={onDirty}
          />
        )}
        {siteType !== 'stream' && removedSource && (
          <p role="alert" className="text-xs text-destructive">
            {t('redir.removeSource')}
          </p>
        )}
        {siteType === 'runtime' && !editing && (
          <FormField label={t('web.typeRuntime')}>
            <NativeSelect
              aria-label={t('web.typeRuntime')}
              value={projectMode ? 'project' : 'php'}
              onChange={(event) => setProjectMode(event.target.value === 'project')}
            >
              <NativeSelectOption value="php">PHP-FPM</NativeSelectOption>
              <NativeSelectOption value="project">{t('runtime.projectHosting')}</NativeSelectOption>
            </NativeSelect>
          </FormField>
        )}
        {siteType === 'runtime' && !projectSite && (
          <SiteRuntimeField environment={environment} editing={editing} />
        )}
        {projectSite ? (
          <SiteDeploymentField
            options={targetOptions}
            unavailable={targetUnavailable}
            source="projects"
            value={selectedProject?.key ?? ''}
            onChange={setSelectedProject}
          />
        ) : siteType === 'deployment' ? (
          <SiteDeploymentField
            options={targetOptions}
            unavailable={targetUnavailable}
            savedAddress={unchangedApp ? deploymentUrl : undefined}
            value={deploymentTargetKey}
            onChange={(target) => {
              onDirty();
              setDeploymentTargetKey(target?.key ?? '');
              setDeploymentUrl(target ? `${target.scheme}://127.0.0.1:${target.port}` : '');
            }}
          />
        ) : siteType === 'subsite' ? (
          <SiteSubsiteField {...fields.subsite} />
        ) : siteType === 'proxy' ? (
          <SiteProxyField
            value={proxyPass}
            fromContainer={fromContainer}
            editing={editing}
            onChange={(next) => {
              onDirty();
              setProxyPass(next);
            }}
            invalid={badProxy}
          />
        ) : siteType === 'stream' ? null : !editing ? (
          <SiteDirectoryField environment={environment} domain={domain} />
        ) : (
          <FormField label={t('siteLink.root')}>
            <code className="block rounded-md border border-border/70 bg-card px-3 py-2 font-mono text-xs wrap-anywhere text-foreground">
              {editing.spec?.root || editing.document_root || (environment.prefix ?? '') + domain}
            </code>
          </FormField>
        )}
        {!editing && siteType === 'proxy' && (
          <SiteDirectoryField environment={environment} domain={domain} />
        )}
        {!editing && hasDocuments && (
          <label className="flex items-center gap-2 text-sm">
            <Switch checked={initializePages} onCheckedChange={setInitializePages} />
            {t('web.initializePages')}
          </label>
        )}
        {detaching && spec?.project && (
          <p className="text-xs text-muted-foreground" role="status">
            {t('project.detach', { name: spec.project.name })}
          </p>
        )}
        <div
          className={
            !editing && groups.length > 0 ? 'grid items-start gap-4 sm:grid-cols-2' : undefined
          }
        >
          {siteType !== 'stream' && (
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
          )}
          {!editing && groups.length > 0 && (
            <FormField label={t('siteGroup.title')}>
              <GroupSelect groups={groups} value={group} onChange={setGroup} />
            </FormField>
          )}
        </div>
        <FormField label={t('web.remark')} htmlFor={fieldId + '-remark'}>
          <Textarea
            rows={2}
            className="min-h-16 resize-y"
            id={fieldId + '-remark'}
            value={remark}
            maxLength={2000}
            onChange={(e) => setRemark(e.target.value)}
          />
        </FormField>
      </FormSection>

      {siteType !== 'stream' && (
        <FormSection>
          <SiteDatabaseFields
            draft={database}
            domain={domain}
            allowCreate={!editing && !!environment.engines}
            onChange={setDatabase}
          />
        </FormSection>
      )}

      {siteType !== 'stream' && (
        <FormSection>
          <div className="min-w-0 space-y-3">
            <SiteCertificateFields {...address.tls} refresh={onSaved} />
          </div>
        </FormSection>
      )}

      {siteType !== 'stream' && (
        <FormSection>
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0 space-y-1">
              <p className="font-medium text-foreground">{t('web.ipv6')}</p>
              <p className="text-xs text-muted-foreground wrap-anywhere">
                {address.bindHost === '0.0.0.0'
                  ? t('web.ipv6Hint')
                  : t('containers.bindAddress') + ' · ' + address.bindHost}
              </p>
            </div>
            <Switch
              aria-label={t('web.ipv6')}
              checked={address.ipv6(ipv6)}
              disabled={address.ipv6Locked}
              onCheckedChange={setIpv6}
            />
          </div>
        </FormSection>
      )}

      {hasDocuments && <SiteDocumentFields {...fields.documents} />}
    </>
  );
}

function SiteDocumentFields({
  advanced,
  setAdvanced,
  storedType,
  runDir,
  setRunDir,
  badRunDir,
  indexes,
  badIndexes,
  rewrite,
  setDocumentOptions,
}: Fields['documents']) {
  const { t } = useI18n();
  const fieldId = useId();
  return (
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
              storedType === 'php'
                ? 'index.php index.html index.htm default.php default.htm default.html'
                : 'index.html index.htm default.htm default.html'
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
        kind={storedType}
        value={rewrite}
        label={t('web.rewrite')}
        onChange={(rewrite) => setDocumentOptions({ rewrite })}
      />
    </CollapsibleSection>
  );
}
