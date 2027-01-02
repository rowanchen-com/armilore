import { useId, type ReactNode } from 'react';
import {
  GitDiff as GitCompareArrows,
  ArrowCounterClockwise as RotateCcw,
} from '@phosphor-icons/react';
import { CollapsibleSection, FormField, FormSection } from '@/components/common/form-section';
import { SettingSwitch } from '@/components/common/setting-switch';
import { canonicalIp } from '@/lib/network';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Textarea } from '@/components/ui/textarea';
import { useI18n } from '@/hooks/use-i18n';
import { type ContainerAdvancedConfig, type HostLimits } from '@/lib/apps/types';
import { RuntimeMappings } from './runtime-mappings';

interface ContainerAdvancedSectionProps {
  hasBind: boolean;
  containerNamePlaceholder: string;
  config: ContainerAdvancedConfig;
  onChange: (next: ContainerAdvancedConfig) => void;
  composeYaml: string;
  onComposeChange: (yaml: string) => void;
  rawComposeTemplate?: string;
  composeStatus?: ReactNode;
  composeNotice?: ReactNode;
  onShowDiff?: () => void;
  hostLimits: HostLimits | null;
  showRemark: boolean;
  runtime?: boolean;
  occupied?: ReadonlySet<number>;
  disabled?: boolean;
}

export function ContainerAdvancedSection({
  hasBind,
  containerNamePlaceholder,
  config,
  onChange,
  composeYaml,
  onComposeChange,
  rawComposeTemplate,
  composeStatus,
  composeNotice,
  onShowDiff,
  hostLimits,
  showRemark,
  runtime,
  occupied,
  disabled = false,
}: ContainerAdvancedSectionProps) {
  const { t } = useI18n();
  const idPrefix = useId();

  const maxCpu = hostLimits?.cpu_cores || undefined;
  const maxMemMb = hostLimits?.memory_mb || undefined;
  const maxMem = maxMemMb && (config.memory_unit === 'G' ? maxMemMb / 1024 : maxMemMb);
  const ipError =
    hasBind &&
    config.allow_port &&
    config.specify_ip.trim() &&
    !canonicalIp(config.specify_ip.trim())
      ? t('containers.invalidBindAddress')
      : '';
  function patch(partial: Partial<ContainerAdvancedConfig>) {
    onChange({ ...config, ...partial });
  }

  return (
    <div className="space-y-4">
      <FormSection>
        <div className="grid min-w-0 gap-4 sm:grid-cols-2">
          {/* Container Name */}
          <div className="col-span-full w-full min-w-0 space-y-1.5">
            <Label htmlFor={`${idPrefix}-cname`}>{t('apps.containerName')}</Label>
            <Input
              id={`${idPrefix}-cname`}
              value={config.container_name}
              maxLength={128}
              className="w-full"
              disabled={disabled}
              placeholder={containerNamePlaceholder}
              onChange={(e) => patch({ container_name: e.target.value })}
            />
          </div>

          {showRemark && (
            <FormField
              className="col-span-full"
              htmlFor={idPrefix + '-remark'}
              label={t('apps.remark')}
            >
              <Input
                id={idPrefix + '-remark'}
                value={config.remark ?? ''}
                maxLength={255}
                disabled={disabled}
                onChange={(e) => patch({ remark: e.target.value })}
              />
            </FormField>
          )}
        </div>
      </FormSection>
      <CollapsibleSection
        title={t('apps.advanced')}
        summary={[
          hasBind && t('apps.allowPort'),
          t('apps.restartPolicy'),
          t('apps.cpuQuota'),
          t('apps.memoryLimit'),
        ]
          .filter(Boolean)
          .join(' · ')}
      >
        {hasBind && (
          <div className="space-y-3">
            <SettingSwitch
              label={t('apps.allowPort')}
              description={t('apps.allowPortHint')}
              checked={config.allow_port}
              disabled={disabled}
              onCheckedChange={(checked) =>
                patch({
                  allow_port: checked,
                  specify_ip: checked ? config.specify_ip : '',
                })
              }
            />
            <FormField
              label={t('apps.specifyIP')}
              htmlFor={idPrefix + '-specip'}
              hint={t('apps.specifyIPPlaceholder')}
              error={ipError}
            >
              <Input
                id={idPrefix + '-specip'}
                value={config.specify_ip}
                className="font-mono"
                disabled={!config.allow_port || disabled}
                placeholder={config.allow_port ? '0.0.0.0' : '127.0.0.1'}
                aria-invalid={!!ipError}
                ref={(el) => {
                  el?.setCustomValidity(ipError);
                }}
                onChange={(e) => patch({ specify_ip: e.target.value })}
              />
            </FormField>
          </div>
        )}
        <div className="grid min-w-0 gap-4 sm:grid-cols-2">
          <div className="min-w-0 space-y-1.5 sm:col-span-2">
            <Label htmlFor={`${idPrefix}-restart`}>
              <span className="text-destructive" aria-hidden="true">
                *
              </span>
              {t('apps.restartPolicy')}
            </Label>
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

          {/* CPU Limit */}
          <div className="min-w-0 space-y-1.5">
            <Label htmlFor={`${idPrefix}-cpu`}>
              <span className="text-destructive" aria-hidden="true">
                *
              </span>
              {t('apps.cpuQuota')}
            </Label>
            <div className="flex items-stretch">
              <Input
                id={`${idPrefix}-cpu`}
                type="number"
                min={0}
                max={maxCpu}
                step="0.01"
                disabled={disabled}
                value={config.cpu_quota}
                onChange={(e) => patch({ cpu_quota: Math.max(0, Number(e.target.value) || 0) })}
                className="rounded-r-none font-mono tabular-nums"
              />
              <span className="inline-flex shrink-0 items-center rounded-r-[7px] border border-l-0 border-input bg-muted px-3 text-sm text-muted-foreground">
                {t('apps.cpuUnit')}
              </span>
            </div>
            <p className="text-xs text-muted-foreground">
              {maxCpu ? t('apps.cpuLimitHint', { max: maxCpu }) : t('apps.unlimitedHint')}
            </p>
          </div>

          {/* Memory Limit */}
          <div className="min-w-0 space-y-1.5">
            <Label htmlFor={`${idPrefix}-mem`}>
              <span className="text-destructive" aria-hidden="true">
                *
              </span>
              {t('apps.memoryLimit')}
            </Label>
            <div className="flex items-stretch">
              <Input
                id={`${idPrefix}-mem`}
                type="number"
                min={0}
                max={maxMem}
                step="0.01"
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
                wrapperClassName="w-[84px] shrink-0"
                className="rounded-l-none border-l-0 bg-muted"
              >
                <NativeSelectOption value="M">MB</NativeSelectOption>
                <NativeSelectOption value="G">GB</NativeSelectOption>
              </NativeSelect>
            </div>
            <p className="text-xs text-muted-foreground">
              {maxMemMb
                ? t('apps.memoryLimitHint', { max: maxMemMb, unit: 'MB' })
                : t('apps.unlimitedHint')}
            </p>
          </div>
        </div>
        <CollapsibleSection title={t('apps.scheduling')} summary={t('apps.unlimitedHint')}>
          <div className="grid gap-4 sm:grid-cols-2">
            {(
              [
                ['cpu_shares', 'apps.cpuShares', 2, 262144],
                ['blkio_weight', 'apps.ioWeight', 10, 1000],
              ] as const
            ).map(([field, label, min, max]) => {
              const value = config[field] ?? 0;
              const invalid =
                value !== 0 && (value < min || value > max || !Number.isInteger(value));
              const hint = t('apps.weightHint', { min, max });
              return (
                <FormField
                  key={field}
                  label={t(label)}
                  htmlFor={idPrefix + field}
                  hint={hint}
                  error={invalid ? hint : ''}
                >
                  <Input
                    type="number"
                    step={1}
                    min={0}
                    max={max}
                    id={idPrefix + field}
                    className="font-mono tabular-nums"
                    value={value}
                    disabled={disabled}
                    aria-invalid={invalid}
                    ref={(el) => {
                      el?.setCustomValidity(invalid ? hint : '');
                    }}
                    onChange={(event) => patch({ [field]: Number(event.target.value) || 0 })}
                  />
                </FormField>
              );
            })}
          </div>
        </CollapsibleSection>
        {runtime && (
          <RuntimeMappings config={config} occupied={occupied} disabled={disabled} patch={patch} />
        )}
        <div className="divide-y">
          <SettingSwitch
            label={t('apps.pullImage')}
            description={t('apps.pullImageHint')}
            checked={config.pull_image}
            disabled={disabled}
            onCheckedChange={(checked) => patch({ pull_image: checked })}
          />
          <SettingSwitch
            label={t('apps.editCompose')}
            description={t('apps.editComposeHint')}
            checked={config.edit_compose}
            disabled={disabled}
            onCheckedChange={(checked) => patch({ edit_compose: checked })}
          />
        </div>
        {config.edit_compose && (
          <div className="min-w-0 space-y-2">
            {(onShowDiff || rawComposeTemplate) && (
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
            {composeNotice}
            {composeStatus ?? (
              <Textarea
                aria-label={t('apps.editCompose')}
                value={composeYaml}
                disabled={disabled}
                rows={13}
                spellCheck={false}
                onChange={(e) => onComposeChange(e.target.value)}
                className="font-mono text-xs leading-relaxed"
              />
            )}
          </div>
        )}
      </CollapsibleSection>
    </div>
  );
}
