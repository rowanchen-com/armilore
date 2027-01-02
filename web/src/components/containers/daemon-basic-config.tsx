import { useId, type ReactNode } from 'react';
import { Link } from 'react-router';
import { ArrowSquareOut } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { useI18n } from '@/hooks/use-i18n';
import {
  defaultSocket,
  rotatesLogs,
  type DaemonConfig,
  type DaemonState,
} from '@/lib/docker/daemon';

const drivers = ['json-file', 'local', 'journald', 'none'];
const registryFields = [
  ['registry_mirrors', 'daemon.mirrors', 'daemon.mirrorHint', 'https://mirror.example.com'],
  ['insecure_registries', 'daemon.private', 'daemon.privateHint', '10.0.0.5:5000'],
] as const;

function Row({
  htmlFor,
  label,
  children,
  hint,
}: {
  htmlFor?: string;
  label: string;
  children: ReactNode;
  hint?: ReactNode;
}) {
  return (
    <div className="grid min-w-0 items-start gap-2 @min-[40rem]:grid-cols-[12rem_minmax(0,1fr)] @min-[40rem]:gap-6">
      <Label className="min-h-6 wrap-anywhere" htmlFor={htmlFor}>
        {label}
      </Label>
      <div className="min-w-0 space-y-2">
        {children}
        {hint && (
          <p className="text-xs leading-relaxed wrap-anywhere text-muted-foreground">{hint}</p>
        )}
      </div>
    </div>
  );
}

interface Props {
  state: DaemonState;
  draft: DaemonConfig;
  rotate: boolean;
  disabled: boolean;
  change: (patch: Partial<DaemonConfig>, rotate?: boolean) => void;
}

export function DaemonBasicConfig({ state, draft, rotate, disabled, change }: Props) {
  const { t } = useI18n();
  const id = useId();
  const originalDriver = state.config.log_driver;
  const gpuAvailable = state.nvidia_runtime;

  function setRotation(enabled: boolean, driver = draft.log_driver) {
    const local = driver === 'local';
    change(
      {
        log_driver: enabled ? (local ? 'local' : 'json-file') : local ? 'json-file' : driver,
        log_max_size: enabled ? (local ? '20m' : '100m') : '',
        log_max_file: enabled ? (local ? '5' : '3') : '',
      },
      enabled,
    );
  }

  return (
    <fieldset className="max-w-4xl min-w-0 space-y-5" disabled={disabled}>
      <legend className="sr-only">{t('daemon.basic')}</legend>
      {registryFields.map(([key, title, hint, example]) => (
        <Row key={key} htmlFor={id + key} label={t(title)} hint={t(hint)}>
          <Textarea
            id={id + key}
            rows={2}
            className="min-h-16 font-mono"
            spellCheck={false}
            placeholder={example}
            value={draft[key].join('\n')}
            onChange={(e) => change({ [key]: e.target.value ? e.target.value.split('\n') : [] })}
          />
        </Row>
      ))}
      <Row htmlFor={id + 'ipv6'} label="IPv6">
        <Switch
          id={id + 'ipv6'}
          disabled={disabled}
          checked={draft.ipv6}
          onCheckedChange={(ipv6) => change({ ipv6 })}
        />
        {draft.ipv6 && (
          <div className="flex flex-wrap items-end gap-3">
            <Label className="grid min-w-0 flex-[1_1_14rem] gap-1.5">
              {t('daemon.subnet')} (fixed-cidr-v6)
              <Input
                className="font-mono"
                spellCheck={false}
                placeholder="fd00:1::/64"
                value={draft.fixed_cidr_v6}
                onChange={(e) => change({ fixed_cidr_v6: e.target.value })}
              />
            </Label>
            <Label className="min-h-control">
              <Switch
                disabled={disabled}
                checked={draft.ip6tables}
                onCheckedChange={(ip6tables) => change({ ip6tables })}
              />
              ip6tables
            </Label>
          </div>
        )}
      </Row>
      <Row htmlFor={id + 'rotation'} label={t('daemon.rotation')} hint={t('daemon.rotationHint')}>
        <Switch
          id={id + 'rotation'}
          disabled={disabled}
          checked={rotate}
          onCheckedChange={(value) => setRotation(value)}
        />
        <div className="grid min-w-0 items-end gap-3 @min-[52rem]:grid-cols-3">
          <Label className="grid min-w-0 gap-1.5">
            {t('dk.logDriver')}
            <NativeSelect
              value={draft.log_driver}
              onChange={(e) => {
                const driver = e.target.value;
                if (driver === originalDriver) {
                  change(
                    {
                      log_driver: driver,
                      log_max_size: state.config.log_max_size,
                      log_max_file: state.config.log_max_file,
                    },
                    rotatesLogs(state.config),
                  );
                } else if (rotate && ['json-file', 'local'].includes(driver)) {
                  change({ log_driver: driver, log_max_size: draft.log_max_size || '100m' });
                } else setRotation(driver === 'local', driver);
              }}
            >
              {!drivers.includes(originalDriver) && (
                <NativeSelectOption value={originalDriver}>{originalDriver}</NativeSelectOption>
              )}
              {drivers.map((name) => (
                <NativeSelectOption key={name} value={name}>
                  {name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Label>
          {rotate && (
            <>
              <Label className="grid min-w-0 gap-1.5">
                {t('dk.logMaxSize')}
                <Input
                  className="font-mono"
                  placeholder={draft.log_driver === 'local' ? '20m' : '100m'}
                  value={draft.log_max_size}
                  onChange={(e) => change({ log_max_size: e.target.value })}
                />
              </Label>
              <Label className="grid min-w-0 gap-1.5">
                {t('dk.logMaxFile')}
                <Input
                  type="number"
                  min={1}
                  className="font-mono"
                  placeholder={draft.log_driver === 'local' ? '5' : '3'}
                  value={draft.log_max_file}
                  onChange={(e) => change({ log_max_file: e.target.value })}
                />
              </Label>
            </>
          )}
        </div>
      </Row>
      <Row htmlFor={id + 'debug'} label={t('daemon.debug')} hint={t('daemon.debugHint')}>
        <div className="flex flex-wrap items-center gap-3">
          <Switch
            id={id + 'debug'}
            disabled={disabled}
            checked={draft.debug}
            onCheckedChange={(debug) => change({ debug })}
          />
          <Button asChild size="xs" variant="link" className="px-0">
            <Link
              to="/logs?tab=host&service=docker.service"
              target="_blank"
              rel="noopener noreferrer"
            >
              {t('logs.viewDetail')}
              <ArrowSquareOut />
            </Link>
          </Button>
        </div>
      </Row>
      <Row htmlFor={id + 'iptables'} label="iptables" hint={t('daemon.iptablesHint')}>
        <Switch
          id={id + 'iptables'}
          disabled={disabled}
          checked={draft.iptables}
          onCheckedChange={(iptables) => change({ iptables })}
        />
      </Row>
      <Row
        htmlFor={id + 'gpu'}
        label={t('daemon.gpu')}
        hint={
          gpuAvailable ? (
            t('daemon.gpuHint')
          ) : (
            <span className="text-warning">
              {t(state.nvidia_ctk ? 'daemon.runtimeMissing' : 'daemon.toolkitMissing')}
            </span>
          )
        }
      >
        <Switch
          id={id + 'gpu'}
          disabled={disabled || (!gpuAvailable && !draft.nvidia)}
          checked={draft.nvidia}
          onCheckedChange={(nvidia) => change({ nvidia })}
        />
      </Row>
      <Row htmlFor={id + 'restore'} label="Live restore" hint={t('daemon.liveHint')}>
        <Switch
          id={id + 'restore'}
          disabled={disabled}
          checked={draft.live_restore}
          onCheckedChange={(live_restore) => change({ live_restore })}
        />
      </Row>
      <Row label={t('daemon.cgroup')}>
        <div
          role="radiogroup"
          aria-label={t('daemon.cgroup')}
          className="flex min-h-6 flex-wrap items-center gap-x-5 gap-y-2"
        >
          {(['', 'cgroupfs', 'systemd'] as const).map((driver) => (
            <Label key={driver} className="cursor-pointer font-normal">
              <input
                type="radio"
                className="size-4 accent-primary"
                name={id + 'driver'}
                value={driver}
                checked={draft.cgroup_driver === driver}
                onChange={() => change({ cgroup_driver: driver })}
              />
              {driver || t('daemon.defaultDriver')}
            </Label>
          ))}
        </div>
      </Row>
      <Row htmlFor={id + 'root'} label={t('dk.dataRoot')}>
        <Input
          id={id + 'root'}
          className="font-mono"
          spellCheck={false}
          placeholder="/var/lib/docker"
          value={draft.data_root}
          onChange={(e) => change({ data_root: e.target.value })}
        />
      </Row>
      <Row
        htmlFor={id + 'socket'}
        label={t('daemon.socket')}
        hint={t('daemon.socketHint', { socket: defaultSocket })}
      >
        <Input
          id={id + 'socket'}
          className="font-mono"
          spellCheck={false}
          placeholder={defaultSocket}
          value={draft.socket}
          onChange={(e) => change({ socket: e.target.value })}
        />
      </Row>
    </fieldset>
  );
}
