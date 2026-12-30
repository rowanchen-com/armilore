import { useId, type ReactNode } from 'react';
import {
  GitDiff as GitCompareArrows,
  ArrowCounterClockwise as RotateCcw,
} from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Textarea } from '@/components/ui/textarea';
import { useI18n } from '@/hooks/use-i18n';
import { type ContainerAdvancedConfig, type HostLimits } from '@/lib/apps/types';

interface ContainerAdvancedSectionProps {
  hasBind: boolean;
  appId: string;
  config: ContainerAdvancedConfig;
  onChange: (next: ContainerAdvancedConfig) => void;
  composeYaml: string;
  onComposeChange: (yaml: string) => void;
  rawComposeTemplate?: string;
  composeStatus?: ReactNode;
  composeNotice?: ReactNode;
  onShowDiff?: () => void;
  hostLimits: HostLimits | null;
  showPullImage?: boolean;
  disabled?: boolean;
}

export function ContainerAdvancedSection({
  hasBind,
  appId,
  config,
  onChange,
  composeYaml,
  onComposeChange,
  rawComposeTemplate,
  composeStatus,
  composeNotice,
  onShowDiff,
  hostLimits,
  showPullImage = true,
  disabled = false,
}: ContainerAdvancedSectionProps) {
  const { t } = useI18n();
  const idPrefix = useId();

  const maxCpu = hostLimits?.cpu_cores ?? 4;
  const maxMemMb = hostLimits?.memory_mb ?? 4096;
  const maxMemDisplay =
    config.memory_unit === 'G' ? Number((maxMemMb / 1024).toFixed(2)) : Number(maxMemMb.toFixed(2));

  function patch(partial: Partial<ContainerAdvancedConfig>) {
    onChange({ ...config, ...partial });
  }

  return (
    <div className="space-y-4 border-t border-border pt-4">
      <div className="grid min-w-0 gap-4 sm:grid-cols-2 [&>div]:min-w-0 [&>div:nth-child(3)]:col-span-full">
        {/* Container Name */}
        <div className="space-y-1.5">
          <Label htmlFor={`${idPrefix}-cname`} className="text-sm font-medium text-foreground">
            {t('apps.containerName')}
          </Label>
          <Input
            id={`${idPrefix}-cname`}
            value={config.container_name}
            disabled={disabled}
            placeholder={t('apps.containerNamePlaceholder', { id: appId })}
            onChange={(e) => patch({ container_name: e.target.value })}
          />
        </div>

        {hasBind && (
          <div className="space-y-1.5">
            <label className="inline-flex cursor-pointer items-center gap-2 select-none">
              <input
                type="checkbox"
                checked={config.allow_port}
                disabled={disabled}
                onChange={(e) =>
                  patch({
                    allow_port: e.target.checked,
                    specify_ip: e.target.checked ? config.specify_ip : '',
                  })
                }
                className="size-4 rounded border-border accent-primary"
              />
              <span className="text-sm font-medium text-foreground">{t('apps.allowPort')}</span>
            </label>
            <p className="text-sm leading-relaxed text-muted-foreground">
              {t('apps.allowPortHint')}
            </p>
          </div>
        )}
        {hasBind && config.allow_port && (
          <div className="space-y-1.5">
            <Label htmlFor={`${idPrefix}-specip`} className="text-sm font-medium text-foreground">
              {t('apps.specifyIP')}
            </Label>
            <Input
              id={`${idPrefix}-specip`}
              value={config.specify_ip}
              disabled={disabled}
              placeholder={t('apps.specifyIPPlaceholder')}
              className="font-mono"
              onChange={(e) => patch({ specify_ip: e.target.value })}
            />
          </div>
        )}
      </div>
      <details className="border-t pt-3">
        <summary className="cursor-pointer text-sm font-medium">
          {t('apps.advanced')} · {t('apps.restartPolicy')} / CPU / RAM / Compose
        </summary>
        <div className="grid min-w-0 gap-4 pt-3 sm:grid-cols-2 [&>div]:min-w-0 [&>div:last-child]:col-span-full">
          {/* Restart Policy */}
          <div className="space-y-1.5">
            <Label htmlFor={`${idPrefix}-restart`} className="text-sm font-medium text-foreground">
              <span className="mr-1 text-destructive" aria-hidden="true">
                *
              </span>
              {t('apps.restartPolicy')}
            </Label>
            <div className="max-w-[280px]">
              <NativeSelect
                id={`${idPrefix}-restart`}
                value={config.restart_policy}
                disabled={disabled}
                onChange={(e) =>
                  patch({
                    restart_policy: e.target.value as ContainerAdvancedConfig['restart_policy'],
                  })
                }
              >
                <NativeSelectOption value="always">{t('apps.restart.always')}</NativeSelectOption>
                <NativeSelectOption value="unless-stopped">
                  {t('apps.restart.unlessStopped')}
                </NativeSelectOption>
                <NativeSelectOption value="on-failure">
                  {t('apps.restart.onFailure')}
                </NativeSelectOption>
                <NativeSelectOption value="no">{t('apps.restart.no')}</NativeSelectOption>
              </NativeSelect>
            </div>
          </div>

          {/* CPU Limit */}
          <div className="space-y-1.5">
            <Label htmlFor={`${idPrefix}-cpu`} className="text-sm font-medium text-foreground">
              <span className="mr-1 text-destructive" aria-hidden="true">
                *
              </span>
              {t('apps.cpuQuota')}
            </Label>
            <div className="flex max-w-[280px] items-stretch">
              <Input
                id={`${idPrefix}-cpu`}
                type="number"
                min={0}
                max={maxCpu}
                step="0.5"
                disabled={disabled}
                value={config.cpu_quota}
                onChange={(e) => patch({ cpu_quota: Math.max(0, Number(e.target.value) || 0) })}
                className="rounded-r-none font-mono tabular-nums"
              />
              <span className="inline-flex shrink-0 items-center rounded-r-[7px] border border-l-0 border-input bg-muted px-3.5 text-sm text-muted-foreground">
                {t('apps.cpuUnit')}
              </span>
            </div>
            <p className="text-sm text-muted-foreground">
              {t('apps.cpuLimitHint', { max: maxCpu })}
            </p>
          </div>

          {/* Memory Limit */}
          <div className="space-y-1.5">
            <Label htmlFor={`${idPrefix}-mem`} className="text-sm font-medium text-foreground">
              <span className="mr-1 text-destructive" aria-hidden="true">
                *
              </span>
              {t('apps.memoryLimit')}
            </Label>
            <div className="flex max-w-[280px] items-stretch">
              <Input
                id={`${idPrefix}-mem`}
                type="number"
                min={0}
                max={maxMemDisplay}
                step="1"
                disabled={disabled}
                value={config.memory_limit}
                onChange={(e) => patch({ memory_limit: Math.max(0, Number(e.target.value) || 0) })}
                className="rounded-r-none font-mono tabular-nums"
              />
              <NativeSelect
                aria-label={t('common.memoryUnit')}
                value={config.memory_unit}
                disabled={disabled}
                onChange={(e) => patch({ memory_unit: e.target.value === 'G' ? 'G' : 'M' })}
                wrapperClassName="w-[90px] shrink-0"
                className="rounded-l-none border-l-0 bg-muted"
              >
                <NativeSelectOption value="M">MB</NativeSelectOption>
                <NativeSelectOption value="G">GB</NativeSelectOption>
              </NativeSelect>
            </div>
            <p className="text-sm text-muted-foreground">
              {t('apps.memoryLimitHint', {
                max: maxMemDisplay,
                unit: config.memory_unit === 'G' ? 'GB' : 'MB',
              })}
            </p>
          </div>

          {/* Pull Image */}
          {showPullImage && (
            <div className="space-y-1">
              <label className="inline-flex cursor-pointer items-center gap-2 select-none">
                <input
                  type="checkbox"
                  checked={config.pull_image}
                  disabled={disabled}
                  onChange={(e) => patch({ pull_image: e.target.checked })}
                  className="size-4 rounded border-border accent-primary"
                />
                <span className="text-sm font-medium text-foreground">{t('apps.pullImage')}</span>
              </label>
              <p className="text-sm text-muted-foreground">{t('apps.pullImageHint')}</p>
            </div>
          )}

          {/* Edit Compose YAML */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="inline-flex cursor-pointer items-center gap-2 select-none">
                <input
                  type="checkbox"
                  checked={config.edit_compose}
                  disabled={disabled}
                  onChange={(e) => patch({ edit_compose: e.target.checked })}
                  className="size-4 rounded border-border accent-primary"
                />
                <span className="text-sm font-medium text-foreground">{t('apps.editCompose')}</span>
              </label>
              {config.edit_compose && (onShowDiff || rawComposeTemplate) && (
                <div className="flex items-center gap-1">
                  {onShowDiff && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={disabled}
                      onClick={onShowDiff}
                    >
                      <GitCompareArrows className="size-3.5" />
                      {t('apps.showDiff')}
                    </Button>
                  )}
                  {rawComposeTemplate && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={disabled || composeYaml === rawComposeTemplate}
                      onClick={() => onComposeChange(rawComposeTemplate)}
                    >
                      <RotateCcw weight="regular" className="size-3.5" />
                      {t('apps.resetCompose')}
                    </Button>
                  )}
                </div>
              )}
            </div>
            <p className="text-sm text-muted-foreground">{t('apps.editComposeHint')}</p>
            {config.edit_compose && composeNotice}
            {config.edit_compose &&
              (composeStatus ?? (
                <Textarea
                  aria-label={t('apps.editCompose')}
                  value={composeYaml}
                  disabled={disabled}
                  rows={13}
                  spellCheck={false}
                  onChange={(e) => onComposeChange(e.target.value)}
                  className="font-mono text-sm leading-relaxed"
                />
              ))}
          </div>
        </div>
      </details>
    </div>
  );
}
