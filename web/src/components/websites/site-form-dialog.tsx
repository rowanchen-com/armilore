import { useEffect, useId, useState } from 'react';
import { ArrowsClockwise as RefreshCw } from '@phosphor-icons/react';
import { Link } from 'react-router';
import { toast } from 'sonner';

import { DatabaseTarget } from '@/components/backups/database-target';
import { AsyncButton } from '@/components/async-button';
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
import { Switch } from '@/components/ui/switch';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import { formatTimestamp } from '@/lib/format';
import type { ApplyResponse, CertItem, Website } from './types';

interface SiteFormDialogProps {
  open: boolean;
  editing?: Website;
  initialProxyPort?: number;
  certs: CertItem[];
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
  editing,
  initialProxyPort,
  certs,
  onClose,
  onSaved,
}: SiteFormDialogProps) {
  const { t } = useI18n();
  const fieldId = useId();
  const spec = editing?.spec;

  const [domain, setDomain] = useState(editing?.primary_domain || '');
  const [aliases, setAliases] = useState(spec?.aliases?.join(', ') || '');
  const [remark, setRemark] = useState(editing?.remark || '');
  const [runDir, setRunDir] = useState(spec?.run_dir || '');
  const [indexes, setIndexes] = useState(spec?.indexes || '');
  const [rewrite, setRewrite] = useState(
    spec?.rewrite || (editing?.site_type === 'static' ? 'spa' : 'none'),
  );
  const [database, setDatabase] = useState(spec?.database ?? null);
  const [php, setPhp] = useState(spec?.php || '');
  const [siteType, setSiteType] = useState(
    editing?.site_type || (initialProxyPort ? 'proxy' : 'static'),
  );
  const [proxyPass, setProxyPass] = useState(
    spec?.proxy_pass || `http://127.0.0.1:${initialProxyPort || 3000}`,
  );
  const [certificate, setCertificate] = useState(
    spec?.certificate_id ? String(spec.certificate_id) : '',
  );
  const [redirect, setRedirect] = useState(Boolean(spec?.force_https));
  const [engines, setEngines] = useState<{ standalone: boolean; system: boolean }>();
  const [selectedEngine, setSelectedEngine] = useState<'standalone' | 'system' | undefined>(
    editing ? (spec?.deployment ?? 'standalone') : undefined,
  );
  const [runtimes, setRuntimes] = useState<string[]>([]);
  const [runtimeRefresh, setRuntimeRefresh] = useState(0);
  const [saving, setSaving] = useState(false);

  const deployment =
    selectedEngine ?? (engines?.system && !engines.standalone ? 'system' : 'standalone');
  const bound = Boolean(editing?.config_path);

  useEffect(() => {
    let active = true;
    api
      .get<string[]>('/websites/php-runtimes', true)
      .then((data) => {
        if (active) setRuntimes(data);
      })
      .catch((err: unknown) => {
        if (active) toast.error(errorMessage(err));
      });
    return () => {
      active = false;
    };
  }, [runtimeRefresh]);

  useEffect(() => {
    let active = true;
    api
      .get<{ standalone: boolean; system: boolean }>('/websites/engines', true)
      .then((data) => {
        if (active) setEngines(data);
      })
      .catch((e: unknown) => {
        if (active) toast.error(errorMessage(e));
      });
    return () => {
      active = false;
    };
  }, []);

  async function handleSubmit() {
    if (saving || !domain.trim()) return;
    setSaving(true);
    try {
      const res = await api.post<ApplyResponse>('/websites', {
        id: editing?.id,
        revision: editing?.revision,
        regenerate: editing?.custom_config ?? false,
        name: editing && editing.name !== editing.primary_domain ? editing.name : domain.trim(),
        remark,
        primary_domain: domain.trim(),
        provider: 'nginx',
        site_type: siteType,
        enabled: editing?.enabled ?? true,
        spec: {
          ...editing?.spec,
          database,
          deployment,
          aliases: aliases.split(/[,\s，]+/).filter(Boolean),
          proxy_pass: siteType === 'proxy' ? proxyPass.trim() : undefined,
          run_dir: siteType === 'proxy' ? '' : runDir.trim(),
          indexes: siteType === 'proxy' ? '' : indexes.trim(),
          rewrite: siteType === 'proxy' ? 'none' : rewrite,
          php: siteType === 'php' ? php : '',
          certificate_id: certificate ? Number(certificate) : undefined,
          force_https: Boolean(certificate) && redirect,
        },
      });
      if (res.applied) {
        toast.success(res.simulated ? t('web.savedConfig') : t('web.applySuccess'));
      } else {
        toast.error(t('web.savedApplyFailed') + (res.apply_error || ''));
      }
      onClose();
      await onSaved();
    } catch (err) {
      toast.error(t('web.saveFailed') + ' · ' + errorMessage(err));
      await onSaved();
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogContent className="max-h-[90vh] max-w-[650px] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{editing ? t('web.editSite') : t('web.addSite')}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3.5">
          <div className="space-y-1.5">
            <Label
              htmlFor={`${fieldId}-domain`}
              className="text-xs font-medium text-subtle-foreground"
            >
              {t('web.domain')}
            </Label>
            <Input
              id={`${fieldId}-domain`}
              value={domain}
              onChange={(e) => setDomain(e.target.value)}
              placeholder="example.com"
            />
          </div>
          <div className="space-y-1.5">
            <Label
              htmlFor={`${fieldId}-aliases`}
              className="text-xs font-medium text-subtle-foreground"
            >
              {t('web.aliases')}
            </Label>
            <Input
              id={`${fieldId}-aliases`}
              value={aliases}
              onChange={(e) => setAliases(e.target.value)}
              placeholder="www.example.com, blog.example.com"
            />
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label
                htmlFor={`${fieldId}-provider`}
                className="text-xs font-medium text-subtle-foreground"
              >
                {t('web.engine')}
              </Label>
              <NativeSelect
                id={`${fieldId}-provider`}
                value={deployment}
                onChange={(e) =>
                  setSelectedEngine(e.target.value === 'system' ? 'system' : 'standalone')
                }
                disabled={bound}
                title={bound ? t('web.engineBound') : t('web.engine')}
                className="disabled:pointer-events-auto"
              >
                <NativeSelectOption value="standalone">
                  {t('web.standaloneNginx')}
                </NativeSelectOption>
                <NativeSelectOption value="system" disabled={!engines?.system}>
                  {t('web.systemNginx')}
                </NativeSelectOption>
              </NativeSelect>
              <p className="text-2xs text-muted-foreground">
                {bound
                  ? t('web.engineBound')
                  : engines && !engines[deployment]
                    ? t('web.noEngine')
                    : t('web.engineHint')}
              </p>
            </div>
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
          {siteType === 'php' && (
            <div className="space-y-2">
              <div className="space-y-1.5">
                <Label
                  htmlFor={`${fieldId}-php`}
                  className="text-xs font-medium text-subtle-foreground"
                >
                  {t('web.runtime')}
                </Label>
                <NativeSelect
                  id={`${fieldId}-php`}
                  value={php}
                  onChange={(e) => setPhp(e.target.value)}
                >
                  <NativeSelectOption value="">
                    {runtimes.length ? '—' : t('web.noRuntime')}
                  </NativeSelectOption>
                  {php && !runtimes.includes(php) && (
                    <NativeSelectOption value={php}>
                      PHP {php.split(':')[1]} · {t('common.stopped')}
                    </NativeSelectOption>
                  )}
                  {runtimes.map((v) => (
                    <NativeSelectOption key={v} value={v}>
                      PHP {v.split(':')[1]} ·{' '}
                      {v.startsWith('managed') ? 'Armilore' : t('web.system')}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </div>
              <div className="flex items-center gap-2">
                <Button variant="outline" size="sm" onClick={() => setRuntimeRefresh((n) => n + 1)}>
                  <RefreshCw weight="regular" />
                  {t('common.refresh')}
                </Button>
                <Button variant="link" size="sm" asChild>
                  <Link
                    to={
                      editing?.php_install_id && php === editing.spec?.php
                        ? '/apps?tab=installed&focus=php&instance=' + editing.php_install_id
                        : '/apps?tab=installed'
                    }
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {t('containers.openApp')} · PHP
                  </Link>
                </Button>
              </div>
            </div>
          )}
          <div className="space-y-2 rounded-md border border-border bg-muted/25 p-3">
            <div className="flex items-center justify-between gap-3">
              <Label htmlFor={fieldId + '-db'}>{t('siteLink.database')}</Label>
              <Switch
                id={fieldId + '-db'}
                checked={!!database}
                onCheckedChange={(checked) =>
                  setDatabase(checked ? { profile: '', name: '' } : null)
                }
              />
            </div>
            {database && (
              <>
                <DatabaseTarget
                  single
                  profile={database.profile}
                  database={database.name}
                  onChange={(profile, name) => setDatabase({ profile, name })}
                />
                <p className="text-xs text-muted-foreground">{t('siteLink.explain')}</p>
              </>
            )}
          </div>
          {siteType !== 'proxy' && (
            <>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label
                    htmlFor={`${fieldId}-rundir`}
                    className="text-xs font-medium text-subtle-foreground"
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
                    className="text-xs font-medium text-subtle-foreground"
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
              <div className="space-y-1.5">
                <Label
                  htmlFor={`${fieldId}-rewrite`}
                  className="text-xs font-medium text-subtle-foreground"
                >
                  {t('web.rewrite')}
                </Label>
                <NativeSelect
                  id={`${fieldId}-rewrite`}
                  value={rewrite}
                  onChange={(e) => setRewrite(e.target.value)}
                >
                  <NativeSelectOption value="none">{t('web.normal')}</NativeSelectOption>
                  {siteType === 'php' ? (
                    <NativeSelectOption value="front">{t('web.front')}</NativeSelectOption>
                  ) : (
                    <NativeSelectOption value="spa">{t('web.spa')}</NativeSelectOption>
                  )}
                </NativeSelect>
              </div>
            </>
          )}
          {siteType === 'proxy' && (
            <div className="space-y-1.5">
              <Label
                htmlFor={`${fieldId}-upstream`}
                className="text-xs font-medium text-subtle-foreground"
              >
                {t('web.upstream')}
              </Label>
              <Input
                id={`${fieldId}-upstream`}
                value={proxyPass}
                onChange={(e) => setProxyPass(e.target.value)}
              />
            </div>
          )}
          <div className="space-y-1.5">
            <Label
              htmlFor={`${fieldId}-cert`}
              className="text-xs font-medium text-subtle-foreground"
            >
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
              <NativeSelectOption value="">{t('web.noCert')}</NativeSelectOption>
              {certs.map((c) => (
                <NativeSelectOption value={String(c.id)} key={c.id}>
                  {c.name} · {formatTimestamp(c.not_after)}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </div>
          {certificate && (
            <div className="flex items-center justify-between rounded-md border border-border bg-muted/35 px-3 py-2">
              <span className="text-xs font-medium text-foreground">{t('web.redirect')}</span>
              <Switch checked={redirect} onCheckedChange={setRedirect} />
            </div>
          )}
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
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>
            {t('common.cancel')}
          </Button>
          <AsyncButton
            disabled={
              !domain.trim() ||
              (!!database && (!database.profile || !database.name.trim())) ||
              (siteType === 'php' && !php) ||
              (siteType === 'proxy' && !proxyPass.trim())
            }
            confirm={
              editing?.custom_config
                ? {
                    title: t('siteLink.regenerate'),
                    description: t('siteLink.manualHint'),
                    destructive: true,
                  }
                : undefined
            }
            onClick={handleSubmit}
          >
            {saving ? t('web.applying') : editing ? t('common.save') : t('common.create')}
          </AsyncButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
