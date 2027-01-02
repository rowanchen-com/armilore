import { useState, type ReactNode } from 'react';
import {
  ArrowSquareOut as ExternalLink,
  Eye,
  EyeSlash as EyeOff,
  FolderOpen,
} from '@phosphor-icons/react';
import { useNavigate } from 'react-router';
import { CopyButton } from '@/components/common/copy-button';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/hooks/use-auth';
import { useI18n } from '@/hooks/use-i18n';
import { instanceAccessUrl, resolveMountPath } from '@/lib/apps/instances';
import { pickLocalized, releaseField } from '@/lib/apps/fields';
import type { AppSavedConfig, HostLimits, InstalledAppInstance } from '@/lib/apps/types';

interface DetailProps {
  instance: InstalledAppInstance;
  config: AppSavedConfig | null;
  busy: boolean;
  hostLimits: HostLimits | null;
  editingWebUI: boolean;
  onEditWebUI: () => void;
  urlEditor: ReactNode;
  onClose: () => void;
}

export function AppParamsDetail({
  instance,
  config,
  busy,
  hostLimits,
  editingWebUI,
  onEditWebUI,
  urlEditor,
  onClose,
}: DetailProps) {
  const { t, locale } = useI18n();
  const { isAdmin } = useAuth();
  const navigate = useNavigate();
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});
  const effectiveWebUI = instanceAccessUrl(instance, hostLimits?.host_ip, config?.web_ui);
  const installFields = instance.actions.find((a) => a.id === 'install')?.fields ?? [];
  return (
    <div className="w-full min-w-0 space-y-5">
      <div className="w-full overflow-hidden rounded-[8px] border border-border bg-card">
        <table className="w-full border-collapse text-sm">
          <tbody className="divide-y divide-border">
            <tr>
              <th className="w-[180px] border-r border-border bg-muted/55 px-4 py-3.5 text-left font-semibold text-subtle-foreground">
                {t('apps.webUI')}
              </th>
              <td className="px-4 py-3.5 text-foreground">
                {!editingWebUI ? (
                  <div className="flex flex-wrap items-center gap-2.5">
                    {effectiveWebUI && (
                      <a
                        href={effectiveWebUI}
                        target="_blank"
                        rel="noreferrer"
                        title={effectiveWebUI}
                        className="inline-flex items-center gap-1 font-mono text-sm break-all text-primary hover:underline"
                      >
                        <span>{effectiveWebUI}</span>
                        <ExternalLink className="size-3.5 shrink-0" />
                      </a>
                    )}
                    {isAdmin && (
                      <Button
                        type="button"
                        variant="outline"
                        size="default"
                        className="shrink-0"
                        onClick={onEditWebUI}
                      >
                        {t('apps.webUICustom')}
                      </Button>
                    )}
                  </div>
                ) : (
                  urlEditor
                )}
              </td>
            </tr>

            {installFields.map((field) => {
              const installedValue = releaseField(field)
                ? (config?.version ?? instance.version)
                : (config?.params[field.key] ?? '');
              const val =
                field.key === 'site_dir'
                  ? resolveMountPath(installedValue, hostLimits?.root_dir, instance.name)
                  : field.key === 'bind' &&
                      config?.advanced?.allow_port &&
                      config.advanced.specify_ip?.trim()
                    ? config.advanced.specify_ip.trim()
                    : installedValue;
              const isPwd = field.type === 'password';
              const showPwd = Boolean(revealed[field.key]);
              const displayVal = pickLocalized(field.display?.[val], locale, val);
              return (
                <tr key={field.key}>
                  <th className="w-[180px] border-r border-border bg-muted/55 px-4 py-3.5 text-left font-semibold text-subtle-foreground">
                    {pickLocalized(field.label, locale, field.key)}
                  </th>
                  <td className="px-4 py-3.5 text-foreground">
                    <div className="flex items-center gap-2">
                      <span className="text-sm text-foreground [overflow-wrap:anywhere]">
                        {!val ? '—' : isPwd && !showPwd ? '••••••••••••' : displayVal}
                      </span>
                      {isPwd && val && (
                        <button
                          type="button"
                          aria-label={t('common.showPassword')}
                          aria-pressed={showPwd}
                          onClick={() =>
                            setRevealed((prev) => ({ ...prev, [field.key]: !showPwd }))
                          }
                          className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
                        >
                          {showPwd ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                        </button>
                      )}
                      {val && (
                        <CopyButton
                          text={val}
                          variant="ghost"
                          size="icon-xs"
                          className="shrink-0 text-muted-foreground"
                        />
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}

            {config?.advanced.remark && !installFields.some((f) => f.key === 'remark') && (
              <tr>
                <th className="w-[180px] border-r border-border bg-muted/55 px-4 py-3.5 text-left font-semibold text-subtle-foreground">
                  {t('apps.remark')}
                </th>
                <td className="px-4 py-3.5 wrap-anywhere">{config.advanced.remark}</td>
              </tr>
            )}
            {config && (
              <>
                <tr>
                  <th className="w-[180px] border-r border-border bg-muted/55 px-4 py-3.5 text-left font-semibold text-subtle-foreground">
                    {t('apps.containerName')}
                  </th>
                  <td className="px-4 py-3.5 font-mono text-sm text-foreground">
                    {config.advanced.container_name.trim() ||
                      instance.container_name ||
                      instance.name}
                  </td>
                </tr>
                <tr>
                  <th className="w-[180px] border-r border-border bg-muted/55 px-4 py-3.5 text-left font-semibold text-subtle-foreground">
                    {t('apps.restartPolicy')}
                  </th>
                  <td className="px-4 py-3.5 font-mono text-sm text-foreground">
                    {config.advanced.restart_policy || 'unless-stopped'}
                  </td>
                </tr>
                <tr>
                  <th className="w-[180px] border-r border-border bg-muted/55 px-4 py-3.5 text-left font-semibold text-subtle-foreground">
                    {t('apps.cpuQuota')} / {t('apps.memoryLimit')}
                  </th>
                  <td className="px-4 py-3.5 font-mono text-sm text-foreground tabular-nums">
                    {config.advanced.cpu_quota > 0
                      ? `${config.advanced.cpu_quota} ${t('apps.cpuUnit')}`
                      : '∞'}{' '}
                    ·{' '}
                    {config.advanced.memory_limit > 0
                      ? `${config.advanced.memory_limit}${config.advanced.memory_unit}B`
                      : '∞'}
                  </td>
                </tr>
              </>
            )}
          </tbody>
        </table>
      </div>

      {instance.mounts && instance.mounts.length > 0 && (
        <div className="w-full min-w-0 space-y-2">
          <div className="text-sm font-medium text-muted-foreground">{t('apps.mounts')}</div>
          <div className="w-full min-w-0 divide-y divide-border overflow-hidden rounded-[8px] border border-border bg-card">
            {instance.mounts.map((m) => {
              const resolved = resolveMountPath(m.host, hostLimits?.root_dir, instance.name);
              return (
                <div
                  key={m.host}
                  className="flex min-w-0 items-center justify-between gap-3 px-4 py-3 text-sm"
                >
                  <div className="min-w-0 flex-1">
                    <div title={resolved} className="truncate font-mono text-foreground">
                      {resolved}
                    </div>
                    {m.description && (
                      <div className="mt-0.5 truncate text-sm text-muted-foreground">
                        {pickLocalized(m.description, locale, '')}
                      </div>
                    )}
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="default"
                    className="shrink-0"
                    disabled={busy}
                    onClick={() => {
                      onClose();
                      navigate(`/files?path=${encodeURIComponent(resolved)}`);
                    }}
                  >
                    <FolderOpen className="size-3.5" />
                    {t('apps.openFolder')}
                  </Button>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
