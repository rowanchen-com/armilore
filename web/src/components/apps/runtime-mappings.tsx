import { useId } from 'react';
import { Plus, Trash } from '@phosphor-icons/react';
import { useI18n } from '@/hooks/use-i18n';
import { validDomain, canonicalIp } from '@/lib/network';
import type { ContainerAdvancedConfig } from '@/lib/apps/types';
import { FormField } from '@/components/common/form-section';
import { Button } from '@/components/ui/button';
import { NativeInput } from '@/components/ui/native-input';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';

interface Props {
  config: ContainerAdvancedConfig;
  occupied?: ReadonlySet<number>;
  patch: (fields: Partial<ContainerAdvancedConfig>) => void;
  disabled: boolean;
}

function invalidLine(value: string, hosts: boolean) {
  const seen = new Set<string>();
  const lines = value.split(/\r?\n/);
  for (const [index, line] of lines.entries()) {
    if (!line) continue;
    if (hosts && index >= 64) return index + 1;
    const split = line.indexOf('=');
    if (split < 1) return index + 1;
    const key = hosts ? line.slice(0, split).trim().toLowerCase() : line.slice(0, split);
    const val = line.slice(split + 1);
    if (seen.has(key)) return index + 1;
    seen.add(key);
    if (hosts) {
      if (!validDomain(key) || (val.trim() !== 'host-gateway' && !canonicalIp(val.trim())))
        return index + 1;
    } else if (
      !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) ||
      /^(LD_|ARMILORE_|(?:PHPRC|PHP_INI_SCAN_DIR|PATH|BASH_ENV|ENV|SHELLOPTS|IFS)$)/.test(key) ||
      /\p{Cc}/u.test(val)
    )
      return index + 1;
  }
}

export function RuntimeMappings({ config, occupied, patch, disabled }: Props) {
  const { t } = useI18n();
  const id = useId();
  const ports = config.extra_ports ?? [];
  const mounts = config.mounts ?? [];
  const taken = new Set(occupied);
  for (const port of ports) if (port.protocol === 'tcp') taken.add(port.host);
  const sourceLabel = t('containers.runtimeSource');
  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-4 border-t pt-4">
      <div className="space-y-2">
        {ports.map((row, index) => {
          function update(values: Partial<typeof row>) {
            patch({ extra_ports: ports.map((v, i) => (i === index ? { ...row, ...values } : v)) });
          }
          const duplicate =
            row.host > 0 &&
            ports.some((v, i) => i !== index && v.host === row.host && v.protocol === row.protocol);
          const busy = row.protocol === 'tcp' && occupied?.has(row.host);
          let next = row.host + 1;
          if (busy) while (next <= 65535 && taken.has(next)) next++;
          return (
            <div key={index} className="space-y-1">
              <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto_auto] items-center gap-2">
                {(['host', 'target'] as const).map((field) => {
                  const label = t(field === 'host' ? 'containers.hostPort' : 'containers.port');
                  return (
                    <Input
                      key={field}
                      type="number"
                      min={1}
                      max={65535}
                      required
                      aria-label={label}
                      placeholder={label}
                      value={row[field] || ''}
                      aria-invalid={field === 'host' && duplicate}
                      ref={(el) => {
                        el?.setCustomValidity(
                          field === 'host' && duplicate ? t('containers.portOverlap') : '',
                        );
                      }}
                      onChange={(e) => update({ [field]: Number(e.target.value) })}
                    />
                  );
                })}
                <NativeSelect
                  aria-label={t('common.protocol')}
                  value={row.protocol}
                  disabled={disabled}
                  onChange={(e) => update({ protocol: e.target.value === 'tcp' ? 'tcp' : 'udp' })}
                >
                  <NativeSelectOption value="tcp">TCP</NativeSelectOption>
                  <NativeSelectOption value="udp">UDP</NativeSelectOption>
                </NativeSelect>
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  aria-label={t('common.delete')}
                  onClick={() => patch({ extra_ports: ports.filter((_, i) => i !== index) })}
                >
                  <Trash />
                </Button>
              </div>
              {duplicate ? (
                <p className="text-sm text-destructive">{t('containers.portOverlap')}</p>
              ) : (
                busy && (
                  <div className="flex flex-wrap items-center gap-2 text-sm text-warning">
                    {t('apps.hostPortBusy', { port: row.host })}
                    {next <= 65535 && (
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        onClick={() => update({ host: next })}
                      >
                        {t('apps.usePort', { port: next })}
                      </Button>
                    )}
                  </div>
                )
              )}
            </div>
          );
        })}
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={ports.length >= 64}
          onClick={() =>
            patch({ extra_ports: [...ports, { host: 0, target: 0, protocol: 'tcp' }] })
          }
        >
          <Plus />
          {t('containers.addPort')}
        </Button>
      </div>
      <div className="space-y-2">
        {mounts.map((row, index) => {
          function update(values: Partial<typeof row>) {
            patch({ mounts: mounts.map((v, i) => (i === index ? { ...row, ...values } : v)) });
          }
          const overlap =
            row.target &&
            mounts.some(
              (v, i) =>
                i !== index &&
                v.target &&
                (v.target === row.target ||
                  v.target.startsWith(row.target + '/') ||
                  row.target.startsWith(v.target + '/')),
            );
          const invalid =
            row.target &&
            (!row.target.startsWith('/') ||
              row.target
                .slice(1)
                .split('/')
                .some((s) => !s || s === '.' || s === '..'));
          const invalidSource =
            row.source &&
            !row.source.startsWith('/') &&
            !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,254}$/.test(row.source);
          const sourceError = invalidSource ? t('containers.invalidVolumeName') : '';
          const error = invalid
            ? t('containers.invalidMountPath')
            : overlap
              ? t('containers.duplicateMount')
              : '';
          return (
            <div key={index} className="space-y-1.5">
              <div className="grid gap-2 sm:grid-cols-2">
                <Input
                  required
                  maxLength={1024}
                  aria-label={sourceLabel}
                  placeholder={sourceLabel}
                  value={row.source}
                  aria-invalid={!!sourceError}
                  ref={(el) => {
                    el?.setCustomValidity(sourceError);
                  }}
                  onChange={(e) => update({ source: e.target.value })}
                />
                <Input
                  required
                  maxLength={1024}
                  aria-label={t('containers.mount')}
                  placeholder={t('containers.mount')}
                  value={row.target}
                  aria-invalid={!!error}
                  ref={(el) => {
                    el?.setCustomValidity(error);
                  }}
                  onChange={(e) => update({ target: e.target.value })}
                />
              </div>
              {(sourceError || error) && (
                <p className="text-sm text-destructive">{sourceError || error}</p>
              )}
              <div className="flex items-center justify-between">
                <label className="flex items-center gap-2 text-sm">
                  <NativeInput
                    type="checkbox"
                    checked={row.read_only}
                    onChange={(e) => update({ read_only: e.target.checked })}
                  />
                  {t('dk.readOnlyMount')}
                </label>
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  aria-label={t('common.delete')}
                  onClick={() => patch({ mounts: mounts.filter((_, i) => i !== index) })}
                >
                  <Trash />
                </Button>
              </div>
            </div>
          );
        })}
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={mounts.length >= 64}
          onClick={() =>
            patch({ mounts: [...mounts, { source: '', target: '', read_only: true }] })
          }
        >
          <Plus />
          {t('dk.addMount')}
        </Button>
        {!!mounts.length && (
          <p className="text-xs text-muted-foreground">{t('containers.runtimeMountHint')}</p>
        )}
      </div>
      {(['environment', 'extra_hosts'] as const).map((key) => {
        const line = invalidLine(config[key] ?? '', key === 'extra_hosts');
        const error = line
          ? t(key === 'environment' ? 'containers.runtimeBadEnv' : 'containers.runtimeBadHost', {
              line,
            })
          : '';
        return (
          <FormField
            key={key}
            error={error}
            htmlFor={id + key}
            label={t(key === 'environment' ? 'containers.environment' : 'containers.extraHosts')}
          >
            <Textarea
              id={id + key}
              aria-invalid={!!error}
              ref={(el) => {
                el?.setCustomValidity(error);
              }}
              rows={3}
              className="font-mono"
              autoComplete="off"
              spellCheck={false}
              placeholder={
                key === 'environment' ? 'APP_ENV=production' : 'host.internal=host-gateway'
              }
              maxLength={32768}
              value={config[key] ?? ''}
              onChange={(e) => patch({ [key]: e.target.value })}
            />
          </FormField>
        );
      })}
    </fieldset>
  );
}
