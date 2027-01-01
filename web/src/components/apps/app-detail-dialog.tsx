import {
  ArrowSquareOut as ExternalLink,
  Folder,
  Plus,
  Storefront as Store,
} from '@phosphor-icons/react';

import { DialogPresence } from '@/components/ui/dialog';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { AppDialog } from '@/components/apps/app-dialog';
import { AppReadme } from './app-readme';
import { useAuth } from '@/hooks/use-auth';
import { useI18n } from '@/hooks/use-i18n';
import { AppLogo } from '@/components/apps/app-logo';
import { seriesLabel } from '@/lib/distro';
import {
  compatibilityMessage,
  installationLabel,
  isMultiInstallApp,
  packageVersionLabel,
  resolveMountPath,
} from '@/lib/apps/instances';
import { pickLocalized } from '@/lib/apps/fields';
import type { AppPackage, HostLimits } from '@/lib/apps/types';

interface AppDetailDialogProps {
  app: AppPackage | null;
  hostLimits: HostLimits | null;
  onClose: () => void;
  onInstall?: (app: AppPackage) => void;
  onManage?: (id: string) => void;
}

export function AppDetailDialog(props: AppDetailDialogProps) {
  return (
    <DialogPresence>
      {props.app && (
        <AppDetailDialogBody key={props.app.id} {...props} app={props.app} />
      )}
    </DialogPresence>
  );
}

function AppDetailDialogBody({
  app,
  hostLimits,
  onClose,
  onInstall,
  onManage,
}: Omit<AppDetailDialogProps, 'app'> & { app: AppPackage }) {
  const { locale, t } = useI18n();
  const { isAdmin } = useAuth();
  const desc = pickLocalized(app.description, locale, app.id);
  const deployLabel = installationLabel(app, t);
  const distro = hostLimits?.distro;
  const targets = app.compatibility?.platforms ?? [];
  const requirements = targets.flatMap((target) => {
    const { id } = target;
    const system = distro?.supported_systems.find((s) => s.id === id);
    if (distro && !system) return [];
    if (system && !system.versions.includes(target.series)) return [];
    const version = target.min_version
      ? target.series + '.x (≥ ' + target.min_version + ')'
      : target.series;
    return [[system?.name ?? id, version, target.arch].filter(Boolean).join(' ')];
  });
  if (!targets.length && app.unavailable === 'host' && distro) {
    for (const system of distro.supported_systems) {
      requirements.push(system.name + ' ' + seriesLabel(system));
    }
  }

  return (
    <AppDialog onClose={onClose} title={t('apps.detailModalTitle', { app: app.name })}>
      <div className="min-h-0 min-w-0 flex-auto space-y-5 overflow-y-auto px-5 py-4 sm:px-6">
        {/* App Hero */}
        <div className="flex items-start gap-4">
          {app.has_logo ? (
            <div className="flex size-16 shrink-0 items-center justify-center rounded-[14px] bg-muted/65 p-2 dark:bg-white/94">
              <AppLogo
                appId={app.id}
                alt={app.name}
                className="size-full object-contain"
                fallback={<Store className="size-7 text-primary" />}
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
                {packageVersionLabel(app, t)}
              </Badge>
              <Badge variant="secondary">{deployLabel}</Badge>
              {app.installed && <Badge variant="success">{t('apps.installed')}</Badge>}
            </div>
            <p className="text-sm leading-relaxed text-subtle-foreground">{desc}</p>
          </div>
        </div>

        {/* Metadata Cards */}
        {app.unavailable && (
          <Alert variant="warning">
            <AlertDescription>
              {compatibilityMessage(t, app.unavailable)}
              {app.unavailable === 'panel' ? (
                <div className="mt-1 font-medium">
                  Armilore {app.compatibility?.min_panel && '≥ ' + app.compatibility.min_panel}{' '}
                  {app.compatibility?.max_panel && '< ' + app.compatibility.max_panel}
                </div>
              ) : (
                distro && (
                  <div className="mt-1 font-medium">
                    {distro.pretty_name || [distro.id, distro.version].join(' ')} · {distro.arch}
                  </div>
                )
              )}
            </AlertDescription>
          </Alert>
        )}
        <div className="grid grid-cols-1 gap-3 rounded-[10px] border border-border bg-muted/35 p-3.5 sm:grid-cols-2">
          {app.homepage && (
            <div className="space-y-0.5">
              <div className="text-sm text-muted-foreground">{t('apps.homepage')}</div>
              <a
                href={app.homepage}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline"
              >
                {app.homepage.replace(/^https?:\/\//, '')}
                <ExternalLink className="size-3" />
              </a>
            </div>
          )}
          {!!requirements.length && (
            <div className="space-y-1 sm:col-span-2">
              <div className="text-sm text-muted-foreground">{t('sysx.matrixLabel')}</div>
              {app.unavailable === 'host' && <div className="text-sm">systemd · AMD64 / ARM64</div>}
              <div className="flex flex-wrap gap-1.5">
                {requirements.map((target) => (
                  <Badge key={target} variant="secondary">
                    {target}
                  </Badge>
                ))}
              </div>
            </div>
          )}
          {app.compatibility && app.compatibility.architectures.length > 0 && (
            <div className="space-y-1">
              <div className="text-sm text-muted-foreground">{t('apps.architectures')}</div>
              <div className="flex flex-wrap gap-1">
                {app.compatibility.architectures.map((arch) => (
                  <Badge key={arch} variant="secondary" className="font-mono text-sm">
                    {arch}
                  </Badge>
                ))}
              </div>
            </div>
          )}
          {(app.requires?.length ?? 0) > 0 && (
            <div className="space-y-1">
              <div className="text-sm text-muted-foreground">
                {t('apps.requires', { items: app.requires!.join(', ') })}
              </div>
            </div>
          )}
          {(app.conflicts?.length ?? 0) > 0 && (
            <div className="space-y-1">
              <div className="text-sm text-warning">
                {t('apps.conflicts', { items: app.conflicts!.join(', ') })}
              </div>
            </div>
          )}
        </div>

        {/* Data Mounts */}
        {app.mounts && app.mounts.length > 0 && (
          <div className="space-y-2">
            <h3 className="text-sm font-semibold text-muted-foreground">{t('apps.mounts')}</h3>
            <div className="divide-y divide-border overflow-hidden rounded-[8px] border border-border bg-card">
              {app.mounts.map((m) => {
                const resolved = resolveMountPath(m.host, hostLimits?.root_dir);
                return (
                  <div key={m.host} className="space-y-0.5 px-3.5 py-2.5 text-sm">
                    <div
                      title={resolved}
                      className="flex items-center gap-1.5 font-mono text-sm text-foreground"
                    >
                      <Folder className="size-3.5 shrink-0 text-muted-foreground" />
                      <span className="truncate">{resolved}</span>
                      {m.container && (
                        <span className="shrink-0 text-muted-foreground">→ {m.container}</span>
                      )}
                    </div>
                    {m.description && (
                      <div className="pl-5 text-sm text-muted-foreground">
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
          <h3 className="text-sm font-semibold text-muted-foreground">{t('apps.readme')}</h3>
          <AppReadme id={app.id} />
        </div>
      </div>

      <footer className="flex shrink-0 flex-wrap items-center gap-2 border-t px-5 py-3 justify-end">
        <Button variant="outline" onClick={onClose}>
          {t('common.close')}
        </Button>
        {app.installed && !isMultiInstallApp(app)
          ? onManage && (
              <Button
                onClick={() => {
                  onClose();
                  onManage(app.id);
                }}
              >
                {t('apps.manage')}
              </Button>
            )
          : !app.unavailable &&
            onInstall && (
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
      </footer>
    </AppDialog>
  );
}
