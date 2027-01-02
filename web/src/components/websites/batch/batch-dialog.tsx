import { X } from '@phosphor-icons/react';
import { useState } from 'react';
import { AsyncButton } from '@/components/common/async-button';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogFooter,
  DialogTitle,
} from '@/components/ui/dialog';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Textarea } from '@/components/ui/textarea';
import { Switch } from '@/components/ui/switch';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import { SiteTypeField } from '../site-type-field';
import { DomainRows } from '../domain-rows';
import { SITE_DOMAIN_LIMIT } from '../domain-values';
import { SiteEngineField, SiteRuntimeField } from '../site-environment-fields';
import { runtimeLabel } from '@/lib/apps/fastcgi';
import { useSiteEnvironment } from '../use-site-environment';
import { SiteMaintenance } from '../site-maintenance';
import type { CertItem, SiteGroup, Website } from '../types';
import { GroupSelect } from '../site-groups';
import { normalizeCertificateName, siteCertificate } from '@/components/certificates/certificate';
import { useCertificateCoverage, useImportReview } from './use-batch-review';
import { SiteCertificateFields } from '../site-certificate-fields';
import { actions, issue, runtimeIssue, type Action, type Kind, type Operation } from './operations';

interface Props {
  groups: SiteGroup[];
  newGroup: number;
  sites: Website[];
  certs: CertItem[];
  elapsed: number;
  onSelect: (next: Website[]) => void;
  onClose: () => void;
  onSubmitted: (id: number) => void;
}

export function SiteBatchDialog({
  sites,
  groups,
  newGroup,
  certs,
  elapsed,
  onSelect,
  onClose,
  onSubmitted,
}: Props) {
  const { t } = useI18n();
  const creating = sites.length === 0;
  const [action, setAction] = useState<Action>('apply');
  const [kind, setKind] = useState<Kind>('static');
  const [group, setGroup] = useState(creating ? newGroup : -1);
  const groupNames = new Map(groups.map((g) => [g.id, g.name]));
  const groupName = group === 0 ? t('siteGroup.none') : groupNames.get(group);
  const [content, setContent] = useState('');
  const [aliasDrafts, setAliasDrafts] = useState(() => new Map<string, string[]>());
  const [skipInvalid, setSkipInvalid] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [certificate, setCertificate] = useState('');
  const [forceHttps, setForceHttps] = useState(false);
  const names = sites.flatMap((s) => [s.primary_domain, ...(s.spec?.aliases ?? [])]);
  const [primary, ...aliases] = names;
  const selection = siteCertificate(
    action === 'certificate' ? certs : [],
    elapsed,
    primary ?? '',
    aliases,
    certificate,
  );
  const cert = selection.current?.c;
  const coverage = useCertificateCoverage(cert, names);
  const [maintenance, setMaintenance] = useState({
    enabled: true,
    message: t('maint.default'),
    retry_minutes: 15,
  });
  const needsRuntime = creating ? kind === 'php' : action === 'php';
  const needsEnvironment = creating || needsRuntime;
  const single = sites.length === 1 ? sites[0] : undefined;
  const environment = useSiteEnvironment(
    needsRuntime,
    single?.spec?.php,
    needsEnvironment,
    single,
    single?.spec?.fastcgi_pool,
  );
  const { php, selectedRuntime } = environment;
  const review = useImportReview(creating ? content : '', kind, aliasDrafts);
  const { entries } = review;
  const ready = entries.filter((item) => !item.error);
  const rejected = entries.length - ready.length;
  const targets = sites.map((site) => {
    const missing = [site.primary_domain, ...(site.spec?.aliases ?? [])].filter((name) =>
      coverage.missing.has(normalizeCertificateName(name)),
    );
    const reason =
      action === 'php' && sites.length > 1
        ? runtimeIssue(site, selectedRuntime)
        : issue(site, action);
    const problem = reason
      ? t(reason)
      : missing.length
        ? t('cert.mismatch') + ' · ' + missing.join(', ')
        : '';
    return { site, problem };
  });
  const eligible = targets.filter((row) => !row.problem).map((row) => row.site);
  const count = creating ? (skipInvalid ? ready.length : entries.length) : sites.length;
  const multiple = count > 1;
  const pool = multiple ? undefined : environment.pool;
  const invalid = creating
    ? (!skipInvalid && rejected > 0) || entries.length > 100
    : eligible.length !== sites.length;
  const deleting = !creating && action === 'delete';
  const valid =
    count > 0 &&
    count <= 100 &&
    !invalid &&
    !working &&
    !review.loading &&
    !review.error &&
    !(
      needsEnvironment &&
      (environment.error || environment.engineLoading || environment.runtimeLoading)
    ) &&
    (!(creating || action === 'group') || !!groupName) &&
    (action !== 'group' || sites.some((site) => (site.group_id ?? 0) !== group)) &&
    (action !== 'certificate' || (coverage.valid && !selection.current?.invalid)) &&
    (!creating || environment.engineReady()) &&
    (!needsRuntime ||
      (multiple
        ? creating
          ? selectedRuntime?.ready
          : !!selectedRuntime
        : environment.runtimeReady)) &&
    (action !== 'maintenance' ||
      (!!maintenance.message.trim() &&
        maintenance.enabled &&
        Number.isInteger(maintenance.retry_minutes) &&
        maintenance.retry_minutes > 0 &&
        maintenance.retry_minutes <= 1440));
  const title = t(creating ? 'siteBatch.create' : actions[action]);
  const description = describe();
  function describe() {
    const background = t('siteBatch.background');
    const runtime =
      needsRuntime && selectedRuntime ? selectedRuntime.name + ' ' + selectedRuntime.version : '';
    const poolSummary = needsRuntime && pool ? t('web.phpPool') + ' · ' + pool : '';
    if (creating) return [runtime, poolSummary, groupName, background].filter(Boolean).join(' · ');
    switch (action) {
      case 'group':
        return [t('siteGroup.moveHint'), groupName].filter(Boolean).join(' · ');
      case 'php':
        return [runtime, poolSummary, background].filter(Boolean).join(' · ');
      case 'certificate':
        return [
          cert?.name,
          selection.staging ? t('cert.stagingHint') : '',
          t('siteBatch.replaceCert'),
          t(forceHttps ? 'web.redirect' : 'siteBatch.http'),
        ]
          .filter(Boolean)
          .join(' · ');
      case 'delete':
        return t('siteBatch.deleteHint');
      case 'disable':
        return t('maint.disableHint');
      case 'maintenance':
        return t('maint.summary');
      case 'resume':
        return t('maint.restore');
      default:
        return background;
    }
  }

  function selectedOperation(): Operation | undefined {
    if (creating)
      return {
        action: 'create',
        kind,
        php: needsRuntime ? php : null,
        fastcgi_pool: needsRuntime ? pool : undefined,
        group_id: group,
        engine: environment.engine,
      };
    switch (action) {
      case 'certificate':
        if (!cert) return;
        return {
          action,
          certificate_id: cert.id,
          fingerprint: cert.fingerprint,
          force_https: forceHttps,
        };
      case 'group':
        return { action, group_id: group };
      case 'php':
        return { action, php, fastcgi_pool: pool };
      case 'maintenance':
        return { action, maintenance };
      case 'http':
      case 'https':
        return { action: 'https', enabled: action === 'https' };
      default:
        return { action };
    }
  }

  async function submit() {
    const operation = selectedOperation();
    if (!valid || !operation) return;
    setWorking(true);
    setError('');
    try {
      const result = await api.post<{ task_id: number }>('/websites/batches', {
        operation,
        sites: sites.map((site) => ({
          id: site.id,
          revision: site.revision,
          domain: site.primary_domain,
        })),
        entries: ready.map((item) => item.entry),
      });
      onSubmitted(result.task_id);
    } catch (err) {
      setError(errorMessage(err));
      if (creating) review.refresh();
      setWorking(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !working) onClose();
      }}
    >
      <DialogContent drawer showCloseButton={!working} aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>{t(creating ? 'siteBatch.create' : 'siteBatch.title')}</DialogTitle>
        </DialogHeader>
        <DialogBody className="space-y-4 text-sm" inert={working}>
          {creating && (
            <SiteTypeField
              value={kind === 'php' ? 'runtime' : kind}
              includeStream={false}
              includeExtended={false}
              onChange={(type) => {
                if (type !== 'static' && type !== 'runtime' && type !== 'proxy') return;
                setSkipInvalid(false);
                setError('');
                setKind(type === 'runtime' ? 'php' : type);
              }}
            />
          )}
          {creating && <SiteEngineField environment={environment} />}
          <div className="grid items-start gap-4 empty:hidden sm:grid-cols-2">
            {!creating && (
              <label className="grid gap-1.5">
                {t('common.actions')}
                <NativeSelect value={action} onChange={(e) => setAction(e.target.value as Action)}>
                  {(Object.keys(actions) as Action[])
                    .filter((value) => value !== 'group' || groups.length > 0)
                    .map((value) => (
                      <NativeSelectOption key={value} value={value}>
                        {t(actions[value])}
                      </NativeSelectOption>
                    ))}
                </NativeSelect>
              </label>
            )}
            {(creating || action === 'group') && groups.length > 0 && (
              <label className="grid min-w-0 gap-1.5">
                {t('siteGroup.title')}
                <GroupSelect groups={groups} value={group} onChange={setGroup} />
              </label>
            )}
            {needsRuntime && (
              <SiteRuntimeField environment={environment} editing={single} multiple={multiple} />
            )}
          </div>
          {action === 'certificate' && (
            <SiteCertificateFields
              selection={selection}
              certificate={certificate}
              setCertificate={setCertificate}
              redirect={forceHttps}
              setRedirect={setForceHttps}
              batch
            />
          )}
          {cert && (
            <div role="status" className="flex flex-wrap items-center gap-2 text-xs">
              {coverage.loading && <span>{t('siteBatch.checkingCert')}</span>}
              {coverage.valid && <span>{t('siteBatch.covered')}</span>}
              {coverage.changed && (
                <span className="text-destructive">{t('siteBatch.changedCert')}</span>
              )}
              {coverage.error && (
                <>
                  <span className="text-destructive wrap-anywhere">{coverage.error}</span>
                  <Button size="xs" variant="outline" onClick={coverage.refresh}>
                    {t('common.refresh')}
                  </Button>
                </>
              )}
            </div>
          )}
          {!creating && needsRuntime && environment.engineError && (
            <p className="text-xs text-destructive" role="alert">
              {environment.engineError}
            </p>
          )}
          {action === 'maintenance' && (
            <SiteMaintenance value={maintenance} manual={false} onChange={setMaintenance} fixed />
          )}
          {creating && (
            <>
              <label className="grid gap-2 text-xs">
                <span>{t(kind === 'proxy' ? 'siteBatch.proxyFormat' : 'siteBatch.format')}</span>
                <Textarea
                  value={content}
                  onChange={(e) => {
                    setSkipInvalid(false);
                    setError('');
                    const value = e.target.value;
                    if (aliasDrafts.size) {
                      const present = new Set(
                        value
                          .split(/\r?\n/)
                          .map((line) => normalizeCertificateName(line.split('|', 1)[0])),
                      );
                      setAliasDrafts(
                        new Map([...aliasDrafts].filter(([name]) => present.has(name))),
                      );
                    }
                    setContent(value);
                  }}
                  spellCheck={false}
                  className="max-h-[30dvh] min-h-28 font-mono text-sm"
                  maxLength={200000}
                  placeholder={
                    kind === 'proxy'
                      ? 'app.example.com | http://127.0.0.1:8080 | App'
                      : 'example.com | example | Home\nblog.example.com'
                  }
                />
              </label>
              <p className="text-xs leading-relaxed text-muted-foreground">
                {t('siteBatch.importHint')}
              </p>
            </>
          )}
          {!creating && (
            <p className="text-xs leading-relaxed text-muted-foreground">{description}</p>
          )}
          {!creating && invalid && eligible.length > 0 && (
            <Button size="sm" variant="outline" onClick={() => onSelect(eligible)}>
              {t('siteBatch.excludeInvalid')} ({count - eligible.length})
            </Button>
          )}
          {review.loading && (
            <p role="status" className="text-xs text-muted-foreground">
              {t('siteBatch.checking')}
            </p>
          )}
          {review.error && (
            <div
              role="alert"
              className="flex items-center justify-between gap-3 text-sm text-destructive"
            >
              <span className="min-w-0 wrap-anywhere">{review.error}</span>
              <Button size="sm" variant="outline" onClick={review.refresh}>
                {t('common.refresh')}
              </Button>
            </div>
          )}
          {!review.loading &&
            !review.error &&
            rejected > 0 &&
            ready.length > 0 &&
            entries.length <= 100 && (
              <label className="flex items-center gap-2 text-sm">
                <Switch
                  checked={skipInvalid}
                  onCheckedChange={setSkipInvalid}
                  aria-label={t('siteBatch.skipInvalid')}
                />
                {t('siteBatch.skipInvalid')} ({rejected})
              </label>
            )}
          {(count > 100 || entries.length > 100) && (
            <p role="alert" className="text-xs text-destructive">
              {t('siteBatch.limit')}
            </p>
          )}
          {(count > 0 || entries.length > 0) && (
            <div className="divide-y rounded-md border">
              {creating
                ? entries
                    .slice(0, 100)
                    .map(({ entry, error, detail, values, issues, duplicate }) => (
                      <div key={entry.line} className="grid gap-1 px-3 py-2">
                        <div className="flex min-w-0 items-start gap-3">
                          <span className="flex h-control items-center text-xs text-muted-foreground">
                            #{entry.line}
                          </span>
                          <div className="min-w-0 flex-1">
                            {duplicate || issues[0] || !entry.domain ? (
                              <p className="flex min-h-control items-center text-sm font-medium wrap-anywhere">
                                {values[0] || '—'}
                              </p>
                            ) : (
                              <DomainRows
                                fixedPrimary
                                label={t('web.domain')}
                                values={values}
                                issues={issues}
                                limit={SITE_DOMAIN_LIMIT}
                                limitMessage={t('web.aliasLimit')}
                                onChange={([, ...rest]) => {
                                  setSkipInvalid(false);
                                  setError('');
                                  setAliasDrafts((old) => {
                                    const next = new Map(old);
                                    if (rest.length) next.set(entry.domain, rest);
                                    else next.delete(entry.domain);
                                    return next;
                                  });
                                }}
                              />
                            )}
                            {entry.name && (
                              <p className="text-xs text-muted-foreground wrap-anywhere">
                                {entry.name}
                              </p>
                            )}
                          </div>
                        </div>
                        <code className="text-xs wrap-anywhere">
                          {kind === 'proxy'
                            ? entry.destination
                            : (environment.prefix || '') + (entry.destination || entry.domain)}
                        </code>
                        {error && (
                          <span className="text-xs text-destructive">
                            {skipInvalid && t('siteBatch.skipped') + ' · '}
                            {t(error)}
                            {detail && <code className="ml-2 wrap-anywhere">{detail}</code>}
                          </span>
                        )}
                      </div>
                    ))
                : targets.map(({ site, problem }) => {
                    return (
                      <div key={site.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
                        <span className="min-w-0 flex-1 font-medium wrap-anywhere">
                          {site.primary_domain}
                        </span>
                        {action === 'group' && (
                          <Badge variant="secondary" className="max-w-52 truncate">
                            {site.group_id ? groupNames.get(site.group_id) : t('siteGroup.none')}
                          </Badge>
                        )}
                        {site.spec?.maintenance?.enabled && (
                          <Badge variant="warning">{t('maint.title')}</Badge>
                        )}
                        <span className="text-xs text-muted-foreground">
                          {site.site_type === 'php'
                            ? runtimeLabel(site.spec?.php, site.php_label)
                            : t(site.site_type === 'static' ? 'web.typeStatic' : 'web.typeProxy')}
                        </span>
                        {site.site_type === 'php' && site.php_pool && (
                          <span className="text-xs text-muted-foreground">
                            {t('web.phpPool')}: <code>{site.php_pool}</code>
                          </span>
                        )}
                        {count > 1 && (
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            title={t('siteBatch.exclude')}
                            aria-label={t('siteBatch.exclude') + ' · ' + site.primary_domain}
                            onClick={() => onSelect(sites.filter((item) => item.id !== site.id))}
                          >
                            <X />
                          </Button>
                        )}
                        {problem && (
                          <span className="basis-full text-xs text-destructive wrap-anywhere">
                            {problem}
                          </span>
                        )}
                      </div>
                    );
                  })}
            </div>
          )}
        </DialogBody>
        <DialogFooter>
          {error && (
            <p
              role="alert"
              className="max-h-20 w-full overflow-y-auto text-sm text-destructive wrap-anywhere"
            >
              {error}
            </p>
          )}
          <span className="mr-auto text-xs text-muted-foreground">{count}/100</span>
          <Button variant="outline" onClick={onClose} disabled={working}>
            {t('common.cancel')}
          </Button>
          <AsyncButton
            disabled={!valid}
            variant={deleting ? 'destructive' : 'default'}
            onClick={submit}
            confirm={{
              title: title + ' · ' + count,
              description,
              destructive: deleting || action === 'disable',
            }}
          >
            {title}
          </AsyncButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
