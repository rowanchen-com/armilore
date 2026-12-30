import { useState, type ReactNode } from 'react';
import { CaretRight } from '@phosphor-icons/react';
import type { ContainerTools } from '@/lib/docker/mappings';
import type { InspectData } from './docker-inspect';
import { ContainerUlimits } from './container-ulimits';
import { useI18n } from '@/hooks/use-i18n';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';

export function OptionSection({
  title,
  children,
  open = false,
}: {
  title: string;
  children: ReactNode;
  open?: boolean;
}) {
  return (
    <details className="group/section min-w-0 rounded-md border" open={open}>
      <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2.5 text-sm font-medium select-none hover:bg-muted/50">
        <CaretRight className="size-3.5 text-muted-foreground transition-transform group-open/section:rotate-90 motion-reduce:transition-none" />
        {title}
      </summary>
      <div className="grid min-w-0 gap-3 border-t p-3">{children}</div>
    </details>
  );
}

function Numeric({
  name,
  label,
  min = 1,
  max = 86400,
  initial,
  step = 1,
  placeholder,
  inactive,
  onValue,
  error,
}: {
  name: string;
  label: string;
  min?: number;
  max?: number;
  initial?: number;
  step?: number;
  placeholder?: string;
  inactive?: boolean;
  onValue?: (value: number) => void;
  error?: string;
}) {
  return (
    <label hidden={inactive} className="grid min-w-0 content-start gap-1.5">
      {label}
      <Input
        name={name}
        type="number"
        disabled={inactive}
        required={initial !== undefined}
        defaultValue={initial}
        min={min}
        max={max}
        step={step}
        placeholder={placeholder}
        onChange={(event) => onValue?.(event.currentTarget.valueAsNumber)}
        aria-invalid={!!error}
        ref={(input) => input?.setCustomValidity(error ?? '')}
      />
      {error && (
        <span role="alert" className="text-xs text-destructive">
          {error}
        </span>
      )}
    </label>
  );
}

export function ResourceFields({
  creating,
  tools,
  current,
}: {
  creating: boolean;
  tools: ContainerTools;
  current?: InspectData;
}) {
  const { t } = useI18n();
  const [restart, setRestart] = useState(creating ? 'unless-stopped' : '');
  const [remove, setRemove] = useState(false);
  const autoRemove = creating ? remove : !!current?.Runtime?.AutoRemove;
  const [memory, setMemory] = useState(0);
  const [reservation, setReservation] = useState(0);
  // Empty update fields keep their current limits. Validate the effective pair.
  const cap = memory || current?.MemoryMiB || 0;
  const soft = reservation || current?.MemoryReservationMiB || 0;
  const invalid = cap > 0 && soft > cap && (memory > 0 || reservation > 0);
  return (
    <OptionSection title={t('containers.resources')} open={!creating}>
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="grid min-w-0 gap-1.5">
          {t('containers.restartPolicy')}
          <NativeSelect
            name="restart"
            disabled={autoRemove}
            value={autoRemove ? 'no' : restart}
            onChange={(e) => setRestart(e.target.value)}
          >
            {!creating && (
              <NativeSelectOption value="">{t('containers.unchanged')}</NativeSelectOption>
            )}
            {['no', 'always', 'unless-stopped', 'on-failure'].map((v) => (
              <NativeSelectOption key={v} value={v}>
                {v}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </label>
        <Numeric name="cpus" label={t('containers.cpus')} min={0.01} max={4096} step={0.01} />
        <Numeric
          name="memory"
          label={t('containers.memory')}
          min={6}
          max={16777216}
          onValue={setMemory}
          error={invalid && !reservation ? t('containers.invalidReservation') : undefined}
        />
        <Numeric name="pids" label={t('containers.processLimit')} max={4194304} />
        <Numeric name="cpu_shares" label={t('containers.cpuShares')} min={2} max={262144} />
        <Numeric
          name="memory_reservation"
          label={t('containers.reservation')}
          min={6}
          max={16777216}
          onValue={setReservation}
          error={invalid && reservation ? t('containers.invalidReservation') : undefined}
        />
        {creating && <Numeric name="opt.shm" label={t('containers.shm')} max={16777216} />}
        <Numeric
          inactive={autoRemove || restart !== 'on-failure'}
          name="restart_retries"
          label={t('containers.retries')}
          min={0}
          max={65535}
          placeholder="0 (∞)"
        />
      </div>
      {((creating && tools) || autoRemove) && (
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            name="opt.auto_remove"
            checked={autoRemove}
            disabled={!creating}
            onChange={(e) => setRemove(e.target.checked)}
          />
          {t('containers.autoRemove')}
        </label>
      )}
      {creating && tools && <ContainerUlimits kinds={tools.ulimits} />}
      <p className="text-xs text-muted-foreground">
        {t(creating ? 'containers.defaults' : 'containers.unchanged')}
      </p>
    </OptionSection>
  );
}

export function StartupFields({ tools }: { tools: ContainerTools }) {
  const { t } = useI18n();
  return (
    <OptionSection title={t('containers.startup')}>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="grid gap-1.5">
          {t('containers.hostname')}
          <Input
            name="opt.hostname"
            maxLength={253}
            pattern="[A-Za-z0-9](?:[A-Za-z0-9\-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9\-]{0,61}[A-Za-z0-9])?)*"
            placeholder="web"
          />
        </label>
        <label className="grid gap-1.5">
          {t('containers.user')}
          <Input
            name="opt.user"
            pattern="[A-Za-z0-9_.][A-Za-z0-9_.\-]{0,127}(?::[A-Za-z0-9_.][A-Za-z0-9_.\-]{0,127})?"
            placeholder="1000:1000"
          />
        </label>
        <label className="grid gap-1.5">
          {t('containers.workdir')}
          <Input name="opt.workdir" pattern="/.*" maxLength={4096} placeholder="/app" />
        </label>
        <label className="grid gap-1.5">
          {t('containers.entrypoint')}
          <Input
            name="opt.entrypoint"
            pattern="(?!\s*-).*\S.*"
            maxLength={4096}
            placeholder="/usr/bin/node"
          />
        </label>
        {tools && (
          <>
            <label className="grid min-w-0 gap-1.5">
              {t('containers.stopSignal')}
              <Input
                name="opt.stop_signal"
                list="docker-stop-signals"
                maxLength={19}
                placeholder="SIGTERM"
              />
              <datalist id="docker-stop-signals">
                {['SIGTERM', 'SIGINT', 'SIGQUIT', 'SIGHUP', 'SIGUSR1', 'SIGUSR2'].map((signal) => (
                  <option key={signal} value={signal} />
                ))}
              </datalist>
            </label>
            <Numeric
              name="opt.stop_timeout"
              label={t('containers.stopTimeout')}
              min={0}
              max={tools.max_stop_seconds}
            />
          </>
        )}
      </div>
      <label className="grid gap-1.5">
        {t('containers.command')}
        <Textarea
          className="min-h-20 font-mono text-xs"
          name="opt.command"
          maxLength={32768}
          spellCheck={false}
          placeholder={'server.js\n--port\n8080'}
        />
      </label>
      <div className="flex flex-wrap gap-x-5 gap-y-2">
        <label className="flex items-center gap-2">
          <input type="checkbox" name="opt.init" />
          Init
        </label>
        <label className="flex items-center gap-2">
          <input type="checkbox" name="opt.tty" />
          TTY
        </label>
        <label className="flex items-center gap-2">
          <input type="checkbox" name="opt.read_only" />
          {t('containers.readOnlyRoot')}
        </label>
        {tools && (
          <>
            <label className="flex items-center gap-2">
              <input type="checkbox" name="opt.open_stdin" />
              {t('containers.openStdin')}
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" name="opt.no_new_privileges" />
              {t('containers.noNewPrivileges')}
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" name="opt.drop_caps" />
              {t('containers.dropCaps')}
            </label>
          </>
        )}
      </div>
    </OptionSection>
  );
}

export function HealthFields() {
  const { t } = useI18n();
  const [health, setHealth] = useState('');
  const [rotate, setRotate] = useState(false);
  return (
    <OptionSection title={t('containers.healthAndLogs')}>
      <label className="grid gap-1.5">
        {t('containers.health')}
        <NativeSelect name="health.mode" value={health} onChange={(e) => setHealth(e.target.value)}>
          <NativeSelectOption value="">{t('containers.inherit')}</NativeSelectOption>
          <NativeSelectOption value="disabled">{t('containers.disableHealth')}</NativeSelectOption>
          <NativeSelectOption value="custom">{t('containers.customHealth')}</NativeSelectOption>
        </NativeSelect>
      </label>
      <fieldset
        hidden={health !== 'custom'}
        disabled={health !== 'custom'}
        className="grid min-w-0 gap-3"
      >
        <label className="grid gap-1.5">
          {t('containers.healthCommand')}
          <Input
            name="health.command"
            required
            pattern=".*\S.*"
            maxLength={4096}
            className="font-mono"
            autoComplete="off"
            placeholder="curl -f http://127.0.0.1/health || exit 1"
          />
        </label>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Numeric name="health.interval" label={t('containers.healthInterval')} initial={30} />
          <Numeric name="health.timeout" label={t('containers.healthTimeout')} initial={5} />
          <Numeric
            name="health.start_period"
            label={t('containers.healthStart')}
            min={0}
            initial={0}
          />
          <Numeric name="health.retries" label={t('containers.retries')} initial={3} max={1000} />
        </div>
      </fieldset>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={rotate} onChange={(e) => setRotate(e.target.checked)} />
        {t('containers.rotation')}
      </label>
      <fieldset hidden={!rotate} disabled={!rotate} className="grid min-w-0 gap-3 sm:grid-cols-2">
        <Numeric name="opt.log_size" label={t('containers.logSize')} initial={10} max={1048576} />
        <Numeric name="opt.log_files" label={t('containers.logFiles')} initial={3} max={1000} />
      </fieldset>
    </OptionSection>
  );
}
