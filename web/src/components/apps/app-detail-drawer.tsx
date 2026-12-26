import { useEffect, useState } from 'react';
import {
  ArrowSquareOut as ExternalLink,
  Folder,
  Plus,
  Storefront as Store,
} from '@phosphor-icons/react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Sheet, SheetBody, SheetContent, SheetFooter, SheetHeader } from '@/components/ui/sheet';
import { Spinner } from '@/components/ui/spinner';
import { useAuth } from '@/hooks/use-auth';
import { useI18n } from '@/hooks/use-i18n';
import { api, apiUrl } from '@/lib/api';
import {
  isMultiInstallApp,
  pickLocalized,
  resolveMountPath,
  type AppDetail,
  type AppPackage,
} from '@/lib/app-catalog';
import type { MessageKey } from '@/lib/i18n';

const DEPLOY_KEYS: Record<string, MessageKey> = {
  standalone: 'apps.deploy.standalone',
  system: 'apps.deploy.system',
  container: 'apps.deploy.container',
};

interface AppDetailDrawerProps {
  app: AppPackage | null;
  rootDir?: string;
  onClose: () => void;
  onInstall: (app: AppPackage) => void;
}

export function AppDetailDrawer(props: AppDetailDrawerProps) {
  if (!props.app) return null;
  return <AppDetailDrawerBody key={props.app.id} {...props} app={props.app} />;
}

function AppDetailDrawerBody({
  app,
  rootDir,
  onClose,
  onInstall,
}: Omit<AppDetailDrawerProps, 'app'> & { app: AppPackage }) {
  const { locale, t } = useI18n();
  const { isAdmin } = useAuth();
  const [detail, setDetail] = useState<AppDetail | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    api
      .get<AppDetail>(`/apps/${app.id}/detail?locale=${encodeURIComponent(locale)}`, true)
      .then((res) => {
        if (active) setDetail(res);
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [app.id, locale]);

  const desc = pickLocalized(app.description, locale, app.id);
  const deployLabel = DEPLOY_KEYS[app.deployment] ? t(DEPLOY_KEYS[app.deployment]) : app.deployment;

  return (
    <Sheet open onOpenChange={(open) => !open && onClose()}>
      <SheetContent size="lg">
        <SheetHeader
          backLabel={t('apps.back')}
          title={t('apps.detailModalTitle', { app: app.name })}
          onBack={onClose}
        />

        <SheetBody className="space-y-5">
          {/* App Hero */}
          <div className="flex items-start gap-4">
            {app.has_logo ? (
              <div className="flex size-16 shrink-0 items-center justify-center rounded-[14px] bg-muted/65 p-2 dark:bg-white/94">
                <img
                  src={apiUrl(`/apps/${app.id}/logo?v=2`)}
                  alt={app.name}
                  className="size-full object-contain"
                />
              </div>
            ) : (
              <div className="flex size-16 shrink-0 items-center justify-center rounded-[14px] bg-muted text-primary">
                <Store className="size-7" />
              </div>
            )}
            <div className="min-w-0 flex-1 space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-lg font-semibold text-foreground">{app.name}</h2>
                <Badge variant="secondary" className="font-mono">
                  {app.installed && !app.actual
                    ? t('apps.unknownVersion')
                    : `v${app.actual || app.version}`}
                </Badge>
                <Badge variant="secondary">{deployLabel}</Badge>
                {app.installed && <Badge variant="success">{t('apps.installed')}</Badge>}
              </div>
              <p className="text-sm leading-relaxed text-subtle-foreground">{desc}</p>
            </div>
          </div>

          {/* Metadata Cards */}
          <div className="grid grid-cols-1 gap-3 rounded-[10px] border border-border bg-muted/35 p-3.5 sm:grid-cols-2">
            {app.homepage && (
              <div className="space-y-0.5">
                <div className="text-xs text-muted-foreground">{t('apps.homepage')}</div>
                <a
                  href={app.homepage}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
                >
                  {app.homepage.replace(/^https?:\/\//, '')}
                  <ExternalLink className="size-3" />
                </a>
              </div>
            )}
            {app.compatibility && app.compatibility.architectures.length > 0 && (
              <div className="space-y-1">
                <div className="text-xs text-muted-foreground">{t('apps.architectures')}</div>
                <div className="flex flex-wrap gap-1">
                  {app.compatibility.architectures.map((arch) => (
                    <Badge key={arch} variant="secondary" className="font-mono text-2xs">
                      {arch}
                    </Badge>
                  ))}
                </div>
              </div>
            )}
            {(app.requires?.length ?? 0) > 0 && (
              <div className="space-y-1">
                <div className="text-xs text-muted-foreground">
                  {t('apps.requires', { items: app.requires!.join(', ') })}
                </div>
              </div>
            )}
            {(app.conflicts?.length ?? 0) > 0 && (
              <div className="space-y-1">
                <div className="text-xs text-warning">
                  {t('apps.conflicts', { items: app.conflicts!.join(', ') })}
                </div>
              </div>
            )}
          </div>

          {/* Data Mounts */}
          {app.mounts && app.mounts.length > 0 && (
            <div className="space-y-2">
              <h3 className="text-xs font-semibold text-muted-foreground">{t('apps.mounts')}</h3>
              <div className="divide-y divide-border overflow-hidden rounded-[8px] border border-border bg-card">
                {app.mounts.map((m) => {
                  const resolved = resolveMountPath(m.host, rootDir);
                  return (
                    <div key={m.host} className="space-y-0.5 px-3.5 py-2.5 text-xs">
                      <div
                        title={resolved}
                        className="flex items-center gap-1.5 font-mono text-xs text-foreground"
                      >
                        <Folder className="size-3.5 shrink-0 text-muted-foreground" />
                        <span className="truncate">{resolved}</span>
                        {m.container && (
                          <span className="shrink-0 text-muted-foreground">→ {m.container}</span>
                        )}
                      </div>
                      {m.description && (
                        <div className="pl-5 text-xs text-muted-foreground">
                          {pickLocalized(m.description, locale, '')}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* README Documentation */}
          <div className="space-y-2">
            <h3 className="text-xs font-semibold text-muted-foreground">{t('apps.readme')}</h3>
            {loading ? (
              <div className="flex items-center justify-center py-8 text-muted-foreground">
                <Spinner className="size-4" />
              </div>
            ) : detail?.readme ? (
              <div className="space-y-2 rounded-[10px] border border-border bg-card p-4 text-sm leading-relaxed text-foreground">
                {detail.readme.split(/\r?\n/).map((line, idx) => {
                  const trimmed = line.trim();
                  if (!trimmed) return <div key={idx} className="h-1" />;
                  if (trimmed.startsWith('# ')) {
                    return (
                      <div key={idx} className="text-base font-semibold text-foreground">
                        {trimmed.slice(2)}
                      </div>
                    );
                  }
                  if (trimmed.startsWith('## ')) {
                    return (
                      <div key={idx} className="pt-2 text-sm font-semibold text-foreground">
                        {trimmed.slice(3)}
                      </div>
                    );
                  }
                  return (
                    <p key={idx} className="text-[13px] leading-relaxed text-subtle-foreground">
                      {trimmed}
                    </p>
                  );
                })}
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">{t('apps.noReadme')}</p>
            )}
          </div>
        </SheetBody>

        <SheetFooter>
          <Button variant="outline" onClick={onClose}>
            {t('common.close')}
          </Button>
          {app.installed && !isMultiInstallApp(app) ? (
            <Button variant="secondary" disabled title={t('apps.singleInstanceInstalledHint')}>
              {t('apps.installed')}
            </Button>
          ) : (
            <Button
              disabled={!isAdmin}
              onClick={() => {
                onClose();
                onInstall(app);
              }}
            >
              {app.installed ? (
                <>
                  <Plus weight="bold" className="size-3.5" />
                  {t('apps.installNew')}
                </>
              ) : (
                t('apps.install')
              )}
            </Button>
          )}
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
