import { Trash } from '@phosphor-icons/react';
import { useI18n } from '@/hooks/use-i18n';
import { ServerPathField } from '@/components/common/server-path-field';
import { NativeInput } from '@/components/ui/native-input';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Switch } from '@/components/ui/switch';
import type { AgentTarget } from '@/lib/agent-target';
import type { MountDraft, PortDraft, ContainerTools } from '@/lib/docker/mappings';

type RowProps<T> = { row: T; change: (patch: Partial<T>) => void; remove: () => void };
function Remove({ remove }: { remove: () => void }) {
  const { t } = useI18n();
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      aria-label={t('common.delete')}
      title={t('common.delete')}
      onClick={remove}
    >
      <Trash className="size-4" />
    </Button>
  );
}
export function PortFields({
  row,
  change,
  remove,
  advanced,
}: RowProps<PortDraft> & { advanced: boolean }) {
  const { t } = useI18n();
  return (
    <div className="grid min-w-0 grid-cols-2 items-end gap-2 sm:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1fr)_6rem_auto]">
      {advanced && (
        <label className="col-span-2 grid min-w-0 gap-1.5 sm:col-span-1">
          {t('containers.bindAddress')}
          <Input
            list={'host-ips-' + row.id}
            required
            value={row.address}
            spellCheck={false}
            onChange={(e) => change({ address: e.target.value })}
          />
          <datalist id={'host-ips-' + row.id}>
            {['127.0.0.1', '0.0.0.0', '::1', '::'].map((ip) => (
              <option key={ip} value={ip} />
            ))}
          </datalist>
        </label>
      )}
      <label className="grid min-w-0 gap-1.5">
        {t('containers.hostPort')}
        <Input
          required={!advanced}
          value={row.host}
          placeholder={advanced ? t('containers.autoPort') : '8080'}
          onChange={(e) => change({ host: e.target.value })}
        />
      </label>
      <label className="grid min-w-0 gap-1.5">
        {t('containers.port')}
        <Input
          required
          value={row.container}
          placeholder="80"
          onChange={(e) => change({ container: e.target.value })}
        />
      </label>
      <NativeSelect
        aria-label="TCP / UDP / SCTP"
        value={row.protocol}
        onChange={(e) => change({ protocol: e.target.value })}
      >
        <NativeSelectOption value="tcp">TCP</NativeSelectOption>
        <NativeSelectOption value="udp">UDP</NativeSelectOption>
        {advanced && <NativeSelectOption value="sctp">SCTP</NativeSelectOption>}
      </NativeSelect>
      <div className="justify-self-end">
        <Remove remove={remove} />
      </div>
      {!advanced && (
        <label className="col-span-full flex items-center gap-2">
          <Switch
            checked={row.address === '0.0.0.0'}
            onCheckedChange={(on) => change({ address: on ? '0.0.0.0' : '127.0.0.1' })}
          />
          {t('containers.public')}
        </label>
      )}
    </div>
  );
}

export function MountFields({
  row,
  change,
  remove,
  node,
  tools,
}: RowProps<MountDraft> & { node?: AgentTarget; tools: ContainerTools }) {
  const { t } = useI18n();
  const bind = row.type === 'bind';
  const tmpfs = row.type === 'tmpfs';
  return (
    <>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {tools && (
          <NativeSelect
            wrapperClassName="w-auto max-w-full"
            aria-label={t('containers.volumeType')}
            value={row.type}
            onChange={(e) => {
              const host = e.target.value === 'bind';
              change({
                type: host ? 'bind' : e.target.value === 'tmpfs' ? 'tmpfs' : 'volume',
                file: false,
                source: '',
                readonly: host,
                noCopy: false,
                propagation: '',
              });
            }}
          >
            <NativeSelectOption value="volume">{t('containers.volume')}</NativeSelectOption>
            <NativeSelectOption value="bind">{t('containers.hostPath')}</NativeSelectOption>
            <NativeSelectOption value="tmpfs">tmpfs</NativeSelectOption>
          </NativeSelect>
        )}
        <label className="inline-flex items-center gap-2">
          <NativeInput
            type="checkbox"
            className="accent-primary"
            checked={row.readonly}
            onChange={(e) => change({ readonly: e.target.checked })}
          />
          {t('dk.readOnlyMount')}
        </label>
        {tools && row.type === 'volume' && (
          <label className="inline-flex items-center gap-2">
            <NativeInput
              type="checkbox"
              className="accent-primary"
              checked={row.noCopy}
              onChange={(e) => change({ noCopy: e.target.checked })}
            />
            {t('containers.volumeNoCopy')}
          </label>
        )}
        <div className="ml-auto">
          <Remove remove={remove} />
        </div>
      </div>
      <div className="grid min-w-0 gap-2 sm:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        {tmpfs ? (
          <div className="grid min-w-0 grid-cols-2 gap-2">
            <label className="grid min-w-0 gap-1.5">
              {t('containers.size')} (MiB)
              <Input
                required
                type="number"
                min={1}
                max={16777216}
                value={row.size}
                onChange={(e) => change({ size: e.target.value })}
              />
            </label>
            <label className="grid min-w-0 gap-1.5">
              {t('containers.tmpfsMode')}
              <Input
                required
                inputMode="numeric"
                pattern="[0-7]{3,4}"
                value={row.mode}
                onChange={(e) => change({ mode: e.target.value })}
              />
            </label>
          </div>
        ) : bind && tools ? (
          <ServerPathField
            label={t('containers.hostPath')}
            node={node}
            initial={tools.docker}
            shortcuts={[tools.docker, tools.sites]}
            allowDirectory
            value={row.source}
            onChange={(source, kind) =>
              change({
                source,
                file: kind === 'file',
                propagation: kind === 'file' ? '' : row.propagation,
              })
            }
          />
        ) : (
          <label className="grid min-w-0 gap-1.5">
            {t('containers.volume')}
            <Input
              list="docker-volumes"
              placeholder="app-data"
              required
              value={row.source}
              onChange={(e) => change({ source: e.target.value })}
            />
          </label>
        )}
        <label className="grid min-w-0 gap-1.5">
          {t('containers.mount')}
          <Input
            placeholder="/data"
            required
            value={row.mount}
            onChange={(e) => change({ mount: e.target.value })}
          />
        </label>
      </div>
      {tmpfs && <p className="text-xs text-muted-foreground">{t('containers.tmpfsNote')}</p>}
      {bind && (
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <label className="inline-flex items-center gap-2">
            {t('containers.propagation')}
            <NativeSelect
              wrapperClassName="w-auto"
              size="sm"
              disabled={row.file}
              value={row.propagation}
              onChange={(e) => change({ propagation: e.target.value })}
            >
              <NativeSelectOption value="">{t('containers.defaultPropagation')}</NativeSelectOption>
              {['rprivate', 'private', 'shared', 'rshared', 'slave', 'rslave'].map((mode) => (
                <NativeSelectOption key={mode} value={mode}>
                  {mode}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </label>
          {node && (
            <span className="text-xs text-muted-foreground">{t('containers.managedBindOnly')}</span>
          )}
        </div>
      )}
    </>
  );
}
