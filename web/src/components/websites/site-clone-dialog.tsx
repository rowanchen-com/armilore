import { useId, useRef, useState } from 'react';
import { ArrowRight } from '@phosphor-icons/react';
import { Link } from 'react-router';

import { AsyncButton } from '@/components/common/async-button';
import { useSqlProfiles } from '@/components/databases/use-sql-profiles';
import { NativeInput } from '@/components/ui/native-input';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';

import { useSiteAddress } from './use-site-address';
import { SiteDomainFields } from './site-domain-fields';
import { SiteCertificateFields } from './site-certificate-fields';
import { databaseRequest, newSiteAccount, type NewDatabase } from './site-database';
import { NewDatabaseFields } from './site-database-fields';
import type { Website, CertItem } from './types';
import { SiteDirectoryField, SiteEngineField, SiteRuntimeField } from './site-environment-fields';
import { useSiteEnvironment } from './use-site-environment';

interface Props {
  source: Website;
  certs: CertItem[];
  elapsed: number;
  refresh: () => Promise<void>;
  onClose: () => void;
  onQueued: (task: number) => void;
}

export function SiteCloneDialog({ source, certs, elapsed, refresh, onClose, onQueued }: Props) {
  const { t } = useI18n();
  const id = useId();
  const submitButton = useRef<HTMLButtonElement>(null);
  const proxy = source.site_type === 'proxy';
  const phpSite = source.site_type === 'php';
  const link = source.spec?.database;
  const { profiles } = useSqlProfiles(!!link);
  const profile = profiles.find((item) => item.name === link?.profile);
  const address = useSiteAddress(certs, elapsed);
  const domain = address.primary;
  const previous = source.spec?.php;
  const environment = useSiteEnvironment(phpSite, previous, true, undefined, undefined, domain);
  const { php, pool } = environment;
  const [remark, setRemark] = useState('');
  const [settings, setSettings] = useState(!source.custom_config);
  const [files, setFiles] = useState(!proxy);
  const [excluded, setExcluded] = useState(phpSite ? '.user.ini' : '');
  const [draft, setDraft] = useState<NewDatabase | null>(null);
  const [saved, setSaved] = useState(false);
  const [enable, setEnable] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [failure, setFailure] = useState('');
  const excludedNames = files
    ? [
        ...new Set(
          excluded
            .split(/[,，]/)
            .map((s) => s.trim())
            .filter(Boolean),
        ),
      ]
    : [];
  const invalidExclusions =
    excludedNames.length > 64 ||
    excludedNames.some(
      (name) =>
        name === '.' ||
        name === '..' ||
        /[/\\*?\p{Cc}]/u.test(name) ||
        new TextEncoder().encode(name).length > 255,
    );
  const db = databaseRequest(draft, domain);
  const copy = db.create_database;
  const sameName = !!copy && copy.database.toLowerCase() === link?.name.toLowerCase();
  const canEnable = settings && !source.spec?.maintenance?.enabled && !(files && phpSite) && !draft;
  const ready =
    address.valid &&
    environment.engineReady() &&
    environment.validDirectory &&
    !invalidExclusions &&
    (!phpSite || environment.runtimeReady) &&
    db.valid &&
    !sameName &&
    (!copy?.account || saved);

  async function submit() {
    if (!ready) return;
    setSubmitting(true);
    setFailure('');
    try {
      const { task_id } = await api.post<{ task_id: number }>(`/websites/${source.id}/clone`, {
        revision: source.revision,
        engine: environment.engine,
        domain: domain,
        root: proxy ? undefined : environment.newRoot,
        remark: remark.trim(),
        ...address.spec,
        files,
        exclude_names: excludedNames,
        settings,
        php: phpSite ? php : undefined,
        fastcgi_pool: phpSite && pool ? pool : undefined,
        database: copy
          ? {
              profile: copy.profile,
              expected: copy.expected,
              database: copy.database,
              account: copy.account,
            }
          : undefined,
        enable: canEnable && enable,
      });
      onQueued(task_id);
    } catch (e) {
      setFailure(errorMessage(e));
      setSubmitting(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && !submitting) onClose();
      }}
    >
      <DialogContent drawer showCloseButton={!submitting} aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>{t('clone.title')}</DialogTitle>
          <div className="flex min-w-0 items-center gap-2 text-sm text-muted-foreground">
            <span className="truncate" title={source.primary_domain}>
              {source.primary_domain}
            </span>
            <ArrowRight className="size-4 shrink-0" />
            <span className="truncate font-medium text-foreground">
              {domain || t('web.domain')}
            </span>
          </div>
        </DialogHeader>
        <form
          className="flex min-h-0 flex-1 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            submitButton.current?.click();
          }}
        >
          <DialogBody>
            <fieldset className="grid min-w-0 gap-4 text-sm" disabled={submitting}>
              <SiteDomainFields
                {...address.names}
                autoFocus
                maxLength={100}
                placeholder="staging.example.com"
                onPrimaryChange={() => setSaved(false)}
              />
              {proxy && (
                <p className="text-xs wrap-anywhere text-muted-foreground">
                  {t('web.typeProxy')} · {source.spec?.proxy_pass}
                </p>
              )}
              <div className="grid gap-3 sm:grid-cols-2">
                <SiteEngineField environment={environment} />
                {phpSite && <SiteRuntimeField environment={environment} />}
              </div>
              {!proxy && <SiteDirectoryField environment={environment} domain={domain} />}
              <SiteCertificateFields {...address.tls} refresh={refresh} />
              <div className="divide-y rounded-lg border px-3">
                {!proxy && (
                  <div className="grid gap-2.5 py-3">
                    <div className="flex items-center justify-between gap-3">
                      <div className="min-w-0 space-y-1">
                        <Label htmlFor={id + '-files'}>{t('clone.files')}</Label>
                        <p className="text-xs text-muted-foreground wrap-anywhere">
                          {source.document_root}
                        </p>
                      </div>
                      <Switch
                        id={id + '-files'}
                        checked={files}
                        onCheckedChange={(v) => {
                          setFiles(v);
                          setEnable(false);
                        }}
                      />
                    </div>
                    {files && (
                      <div className="grid gap-1.5">
                        <Label htmlFor={id + '-exclude'}>{t('clone.exclude')}</Label>
                        <Input
                          id={id + '-exclude'}
                          value={excluded}
                          onChange={(e) => setExcluded(e.target.value)}
                          placeholder=".git, cache"
                          spellCheck={false}
                          aria-invalid={invalidExclusions}
                          aria-describedby={id + '-exclude-help'}
                        />
                        <p
                          id={id + '-exclude-help'}
                          role={invalidExclusions ? 'alert' : undefined}
                          className={
                            invalidExclusions
                              ? 'text-xs text-destructive'
                              : 'text-xs text-muted-foreground'
                          }
                        >
                          {t(invalidExclusions ? 'clone.invalidExclusions' : 'clone.excludeHint')}
                        </p>
                        <p className="text-xs text-muted-foreground">{t('clone.fileHint')}</p>
                      </div>
                    )}
                  </div>
                )}
                <div className="flex items-center justify-between gap-3 py-3">
                  <div className="space-y-1">
                    <Label htmlFor={id + '-settings'}>{t('clone.settings')}</Label>
                    <p className="text-xs text-muted-foreground">
                      {t(
                        source.custom_config
                          ? 'clone.manual'
                          : settings
                            ? 'clone.inherit'
                            : 'clone.fresh',
                      )}
                    </p>
                    {settings && !!source.spec?.redirects?.length && (
                      <p className="text-xs text-muted-foreground">{t('redir.cloned')}</p>
                    )}
                  </div>
                  <Switch
                    id={id + '-settings'}
                    checked={settings}
                    disabled={source.custom_config}
                    onCheckedChange={(v) => {
                      setSettings(v);
                      setEnable(false);
                    }}
                  />
                </div>
                {link && (
                  <div className="grid min-w-0 gap-3 py-3">
                    <div className="flex items-center justify-between gap-3">
                      <div className="space-y-1">
                        <Label htmlFor={id + '-database'}>{t('clone.database')}</Label>
                        <p className="text-xs text-muted-foreground wrap-anywhere">
                          {link.profile} / {link.name}
                        </p>
                        {!profile && (
                          <Link
                            className="text-xs underline"
                            to="/databases"
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            {t('nav.databases')}
                          </Link>
                        )}
                      </div>
                      <Switch
                        id={id + '-database'}
                        checked={!!draft}
                        disabled={!profile}
                        onCheckedChange={(v) => {
                          setDraft(
                            v && profile
                              ? {
                                  mode: 'new',
                                  charset: 'utf8mb4',
                                  target: profile,
                                  account: newSiteAccount(profile),
                                }
                              : null,
                          );
                          setSaved(false);
                          setEnable(false);
                        }}
                      />
                    </div>
                    {draft && (
                      <>
                        <p className="text-xs text-muted-foreground">
                          {t(profile?.engine === 'mysql' ? 'clone.mysql' : 'clone.postgres')}
                        </p>
                        <NewDatabaseFields
                          cloning
                          draft={draft}
                          domain={domain}
                          onChange={(next) => {
                            setSaved(false);
                            setDraft(next);
                          }}
                        />
                        {sameName && (
                          <p role="alert" className="text-xs text-destructive">
                            {t('clone.different')}
                          </p>
                        )}
                        {draft.account && (
                          <label className="flex items-center gap-2 text-xs">
                            <NativeInput
                              type="checkbox"
                              checked={saved}
                              disabled={!db.valid || sameName}
                              onChange={(e) => setSaved(e.target.checked)}
                            />
                            {t('clone.saved')}
                          </label>
                        )}
                      </>
                    )}
                  </div>
                )}
              </div>
              <label className="grid gap-1.5">
                {t('web.remark')}
                <Input
                  maxLength={2000}
                  value={remark}
                  onChange={(e) => setRemark(e.target.value)}
                />
              </label>
              {canEnable ? (
                <div className="flex items-center justify-between gap-3">
                  <Label htmlFor={id + '-enable'}>{t('clone.enable')}</Label>
                  <Switch id={id + '-enable'} checked={enable} onCheckedChange={setEnable} />
                </div>
              ) : (
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {t(source.spec?.maintenance?.enabled ? 'maint.clone' : 'clone.review')}
                </p>
              )}
            </fieldset>
          </DialogBody>
          <DialogFooter>
            {failure && (
              <p
                role="alert"
                className="mr-auto max-h-20 overflow-auto text-xs text-destructive wrap-anywhere"
              >
                {failure}
              </p>
            )}
            <Button type="button" variant="outline" disabled={submitting} onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <AsyncButton
              ref={submitButton}
              disabled={!ready || submitting}
              onClick={submit}
              confirm={address.confirmStaging}
            >
              {t('clone.submit')}
            </AsyncButton>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
