import { RebuildLimits } from './container-reconfiguration-limits';
import { useRef, useState } from 'react';
import { Plus, X } from '@phosphor-icons/react';
import { useI18n } from '@/hooks/use-i18n';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import type { AgentTarget } from '@/lib/agent-target';
import type { ContainerTools, MappingIssue } from '@/lib/docker/mappings';
import type { EditableConfig, ConfigDraft } from '@/lib/docker/reconfiguration';
import { ContainerMappings } from './container-mappings';
import { OptionSection, StartupFields, HealthFields } from './container-options';
import { ContainerUlimits } from './container-ulimits';
import { EndpointFields } from './docker-resource-fields';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Textarea } from '@/components/ui/textarea';

type Props = {
  config: EditableConfig;
  draft: ConfigDraft;
  change: (draft: ConfigDraft) => void;
  tools: ContainerTools;
  node?: AgentTarget;
  issue?: MappingIssue;
};

function EnvironmentChanges({ config, draft, change }: Pick<Props, 'config' | 'draft' | 'change'>) {
  const { t } = useI18n();
  const next = useRef(0);
  const { env } = draft;
  function add(name = '') {
    change({ ...draft, env: [...env, { id: ++next.current, name, value: '', existing: !!name }] });
  }
  function update(id: number, patch: Partial<ConfigDraft['env'][number]>) {
    change({ ...draft, env: env.map((row) => (row.id === id ? { ...row, ...patch } : row)) });
  }
  const selected = new Set(env.filter((row) => row.existing).map((row) => row.name));
  return (
    <OptionSection title={t('containers.envCount')} open={!!env.length || !!draft.bulkEnv}>
      <p className="text-xs leading-relaxed text-muted-foreground">{t('containers.envPrivate')}</p>
      <Textarea
        aria-label={t('containers.environment')}
        placeholder={t('containers.environment')}
        value={draft.bulkEnv ?? ''}
        autoComplete="off"
        spellCheck={false}
        onChange={(event) => change({ ...draft, bulkEnv: event.target.value })}
      />
      {config.env_names.length > 0 && (
        <div className="flex max-h-32 flex-wrap gap-1.5 overflow-y-auto">
          {config.env_names.map((name) => (
            <Button
              key={name}
              type="button"
              size="sm"
              variant="outline"
              className="h-auto max-w-full py-1 font-mono text-xs"
              disabled={selected.has(name)}
              onClick={() => add(name)}
            >
              <span className="truncate" title={name}>
                {name}
              </span>
            </Button>
          ))}
        </div>
      )}
      {env.map((row) => (
        <div
          key={row.id}
          className="grid min-w-0 gap-2 rounded-md border p-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-center"
        >
          {row.existing ? (
            <code className={row.unset ? 'break-all text-destructive line-through' : 'break-all'}>
              {row.name}
            </code>
          ) : (
            <Input
              required
              aria-label={t('containers.variableName')}
              autoComplete="off"
              placeholder="KEY"
              spellCheck={false}
              value={row.name}
              onChange={(e) => update(row.id, { name: e.target.value })}
            />
          )}
          {row.unset ? (
            <span className="text-xs text-destructive">{t('containers.unsetVariable')}</span>
          ) : (
            <Input
              type="password"
              required={row.existing}
              autoComplete="new-password"
              aria-label={t('containers.variableValue')}
              placeholder={t('containers.variableValue')}
              value={row.value}
              onChange={(e) => update(row.id, { value: e.target.value })}
            />
          )}
          <div className="flex items-center justify-end gap-1">
            {row.existing && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => update(row.id, { unset: !row.unset })}
              >
                {t(row.unset ? 'common.edit' : 'common.delete')}
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label={t('common.cancel')}
              title={t('common.cancel')}
              onClick={() => change({ ...draft, env: env.filter((item) => item.id !== row.id) })}
            >
              <X className="size-4" />
            </Button>
          </div>
        </div>
      ))}
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="justify-self-start"
        onClick={() => add()}
      >
        <Plus className="size-4" />
        {t('containers.addVariable')}
      </Button>
    </OptionSection>
  );
}

export function ContainerReconfiguration({ config, draft, change, node, tools, issue }: Props) {
  const [network, setNetwork] = useState('');
  const { t } = useI18n();
  const { detach, mappings, replacePorts } = draft;
  return (
    <>
      {config.can_publish && (
        <div className="grid gap-2">
          <label className="flex items-center justify-between gap-3">
            {t('containers.editPorts')}
            <Switch
              disabled={config.needs_ports}
              checked={replacePorts}
              onCheckedChange={(value) => change({ ...draft, replacePorts: value })}
            />
          </label>
          {config.needs_ports && (
            <p className="text-xs leading-relaxed text-amber-700 dark:text-amber-300">
              {t('containers.resolvePorts')}
            </p>
          )}
          {!replacePorts && mappings.ports.length > 0 && (
            <div className="flex max-h-24 flex-wrap gap-1.5 overflow-auto">
              {mappings.ports.map((row) => (
                <code key={row.id} className="rounded bg-muted px-1.5 py-1 text-xs break-all">
                  {row.address.includes(':') ? '[' + row.address + ']' : row.address || '*'}:
                  {row.host || t('containers.autoPort')} → {row.container}/{row.protocol}
                </code>
              ))}
            </div>
          )}
          {replacePorts && !mappings.publishAll && !mappings.ports.length && (
            <p className="text-xs text-amber-700 dark:text-amber-300">
              {t('containers.unpublishAll')}
            </p>
          )}
        </div>
      )}
      <ContainerMappings
        image=""
        tools={tools}
        node={node}
        isolated={!config.can_publish}
        portsEnabled={replacePorts}
        issue={issue}
        draft={mappings}
        onChange={(next) => change({ ...draft, mappings: next })}
        existingMounts={config.mounts.map((entry) => {
          const removed = detach.includes(entry.mount);
          return (
            <div
              key={entry.mount}
              className="flex min-w-0 items-center justify-between gap-2 border-b pb-2"
            >
              <div className="grid min-w-0 gap-1">
                <code className={removed ? 'break-all text-destructive line-through' : 'break-all'}>
                  {entry.mount}
                </code>
                <span className="text-xs break-all text-muted-foreground">
                  {entry.type} · {entry.readonly ? 'ro' : 'rw'}
                  {entry.source && ' · ' + entry.source}
                </span>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() =>
                  change({
                    ...draft,
                    detach: removed
                      ? detach.filter((path) => path !== entry.mount)
                      : [...detach, entry.mount],
                  })
                }
              >
                {t(removed ? 'containers.keepMount' : 'containers.detachMount')}
              </Button>
            </div>
          );
        })}
      />
      {config.limits && (
        <RebuildLimits
          current={config.limits}
          fields={draft.limits}
          change={(limits) => change({ ...draft, limits })}
        />
      )}
      <EnvironmentChanges config={config} draft={draft} change={change} />
      {config.flags && tools && (
        <>
          <label className="flex items-center justify-between gap-3">
            {t('containers.startup')} · {t('containers.healthAndLogs')}
            <Switch
              checked={!!draft.runtime}
              onCheckedChange={(runtime) => change({ ...draft, runtime })}
            />
          </label>
          {draft.runtime && (
            <>
              <p className="text-sm text-muted-foreground">{t('containers.patchHint')}</p>
              <StartupFields tools={tools} flags={config.flags} />
              <HealthFields />
              <ContainerUlimits kinds={tools.ulimits} />
              <label className="grid gap-1">
                {t('containers.labels')}
                <Textarea name="opt.labels" placeholder="region=eu" />
              </label>
              <label className="grid gap-1">
                DNS
                <Textarea name="opt.dns" placeholder="192.168.1.1" />
              </label>
              <label className="grid gap-1">
                {t('containers.network')}
                <NativeSelect
                  name="network"
                  value={network}
                  onChange={(e) => setNetwork(e.target.value)}
                >
                  <NativeSelectOption value="">{t('containers.unchanged')}</NativeSelectOption>
                  {config.networks
                    .filter((n) => !['bridge', 'host', 'none'].includes(n))
                    .map((n) => (
                      <NativeSelectOption key={n} value={n}>
                        {n}
                      </NativeSelectOption>
                    ))}
                </NativeSelect>
              </label>
              <EndpointFields key={network} network={network} />
            </>
          )}
        </>
      )}
    </>
  );
}
