import { DialogPresence } from '@/components/ui/dialog';
import { dockerState, type ContainerMember } from '@/lib/docker/resources';
import { useDeferredValue, useMemo, useState } from 'react';
import { LogTerminalViewer } from '@/components/logs/log-terminal-viewer';
import { SearchField } from '@/components/common/search-field';
import {
  NativeSelect,
  NativeSelectOption,
  NativeSelectOptGroup,
} from '@/components/ui/native-select';
import { CalendarBlank, Export } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import { LogRangeDialog } from './log-range-dialog';
import type { AgentTarget } from '@/lib/agent-target';
import {
  describeRange,
  type LogDialog,
  type LogQuery,
  type LogTools,
  type LogRequest,
} from '@/lib/docker/logs';
import { Switch } from '@/components/ui/switch';
import { useI18n } from '@/hooks/use-i18n';

const timestamp = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z\s/;

export function DockerLogs({
  name,
  node,
  tools,
  dialog,
  setDialog,
  limited,
  request,
  missing,
  project,
  containers,
  query,
  onChange,
  text,
  truncated,
  follow,
  onFollowChange,
  loading,
  full,
}: {
  name: string;
  node?: AgentTarget;
  tools?: LogTools | null;
  dialog?: LogDialog;
  setDialog: (value?: LogDialog) => void;
  limited?: boolean;
  request: LogRequest;
  missing?: boolean;
  project: boolean;
  containers: ContainerMember[];
  query: LogQuery;
  onChange: (query: LogQuery) => void;
  text: string;
  truncated?: boolean;
  follow: boolean;
  onFollowChange: (value: boolean) => void;
  loading: boolean;
  full: boolean;
}) {
  const { t } = useI18n();
  const [filter, setFilter] = useState('');
  const [timestamps, setTimestamps] = useState(true);
  const search = useDeferredValue(filter.trim());
  const { member, service, since, tail, range } = query;
  const services = [
    ...new Set([service, ...containers.map((c) => c.service || '')].filter(Boolean)),
  ].sort();
  const { lines, size } = useMemo(() => {
    const needle = search.toLowerCase();
    let lines = text ? text.split('\n') : [];
    if (!timestamps) lines = lines.map((line) => line.replace(timestamp, ''));
    if (needle) lines = lines.filter((line) => line.toLowerCase().includes(needle));
    return { lines, size: new Blob([lines.join('\n')]).size };
  }, [text, timestamps, search]);
  const source = service
    ? name + '-' + service
    : containers.find((c) => c.id === member)?.name || (member ? member.slice(0, 12) : name);
  const file = node ? node.name + '-' + source : source;
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        {project && (containers.length > 0 || !!service || !!member) && (
          <NativeSelect
            size="sm"
            wrapperClassName="min-w-0 max-w-full sm:max-w-60"
            aria-label={t('sysx.allLogs')}
            value={service ? 'service:' + service : member}
            onChange={(e) => {
              const value = e.target.value;
              const group = value.startsWith('service:');
              onChange({
                ...query,
                service: group ? value.slice(8) : '',
                member: group ? '' : value,
              });
            }}
          >
            <NativeSelectOption value="">{t('sysx.allLogs')}</NativeSelectOption>
            {services.length > 0 && (
              <NativeSelectOptGroup label={t('containers.services')}>
                {services.map((s) => (
                  <NativeSelectOption key={s} value={'service:' + s}>
                    {t('containers.services')} · {s}
                  </NativeSelectOption>
                ))}
              </NativeSelectOptGroup>
            )}
            {!!member && !containers.some((c) => c.id === member) && (
              <NativeSelectOption value={member} disabled>
                {member.slice(0, 12)} {missing && ' · ' + t('logs.memberGone')}
              </NativeSelectOption>
            )}
            <NativeSelectOptGroup label={t('containers.containers')}>
              {containers.map((c) => (
                <NativeSelectOption key={c.id} value={c.id}>
                  {c.name} · {dockerState(c.state, t)}
                </NativeSelectOption>
              ))}
            </NativeSelectOptGroup>
          </NativeSelect>
        )}
        <NativeSelect
          size="sm"
          wrapperClassName="w-fit"
          aria-label={t('logs.timeRange')}
          value={range ? 'range' : since}
          onChange={(e) => {
            if (e.target.value === 'range') return;
            onChange({ ...query, since: Number(e.target.value), range: undefined });
          }}
        >
          {range && <NativeSelectOption value="range">{t('logs.customRange')}</NativeSelectOption>}
          <NativeSelectOption value={0}>{t('logs.noLimit')}</NativeSelectOption>
          {[5, 10, 15, 60, 240, 360, 1440, 10080].map((min) => (
            <NativeSelectOption value={min * 60} key={min}>
              {min < 60
                ? t('common.durationMinutes', { count: min })
                : min < 1440
                  ? t('common.durationHours', { count: min / 60 })
                  : t('common.durationDays', { count: min / 1440 })}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        {tools && (
          <Button
            type="button"
            size="sm"
            variant={range ? 'secondary' : 'outline'}
            onClick={() => setDialog('range')}
          >
            <CalendarBlank />
            {t('logs.customRange')}
          </Button>
        )}
        <NativeSelect
          size="sm"
          wrapperClassName="w-fit"
          aria-label={t('containers.logTail')}
          value={tail}
          onChange={(e) => onChange({ ...query, tail: Number(e.target.value) })}
        >
          {[100, 200, 500, 1000, 2000].map((count) => (
            <NativeSelectOption key={count} value={count}>
              {t('containers.lines', { count })}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <label className="flex cursor-pointer items-center gap-2 text-sm">
          <Switch
            checked={timestamps}
            onCheckedChange={(next) => {
              onFollowChange(true);
              setTimestamps(next);
            }}
          />
          {t('logs.timestamps')}
        </label>
        <SearchField
          size="sm"
          label={t('logs.filterLines')}
          className="min-w-36 flex-1 sm:w-auto"
          value={filter}
          onChange={setFilter}
        />
        {tools && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={!!missing}
            onClick={() => setDialog('export')}
          >
            <Export />
            {t('logs.exportRange')}
          </Button>
        )}
      </div>
      {range && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs tabular-nums">
          <span>
            {describeRange(range)} · {Intl.DateTimeFormat().resolvedOptions().timeZone}
          </span>
          <Button
            size="xs"
            variant="outline"
            type="button"
            onClick={() => onChange({ ...query, range: undefined })}
          >
            {t('logs.returnLive')}
          </Button>
        </div>
      )}
      <DialogPresence>
        {dialog && tools && (
          <LogRangeDialog
            tools={tools}
            filename={source}
            request={request}
            node={node}
            exporting={dialog === 'export'}
            apply={(range) => onChange({ ...query, range })}
            close={() => setDialog(undefined)}
          />
        )}
      </DialogPresence>
      {(truncated || (range && limited)) && (
        <p className="text-xs text-muted-foreground">
          {truncated ? t('logs.truncated') : t('logs.tailOnly', { count: tail })}
        </p>
      )}
      <LogTerminalViewer
        key={[member, service, since, tail, range?.start, range?.end].join(':')}
        filename={file + '.log'}
        lines={lines}
        size={size}
        mode="system"
        search={search}
        follow={follow}
        onFollowChange={range ? undefined : onFollowChange}
        loading={loading}
        fill
        heightClass={
          full ? 'h-auto min-h-36 flex-1' : 'h-[clamp(12rem,48dvh,40rem)] min-h-36 shrink'
        }
        emptyText={t(search && text ? 'logs.noMatch' : 'logs.noLogLines')}
      />
    </>
  );
}
