import { useId, useRef, useState } from 'react';
import { toast } from 'sonner';
import { CaretRight, Plus } from '@phosphor-icons/react';
import { TimeZoneSelect } from '@/components/common/time-zone-select';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/hooks/use-i18n';
import type { useSchedulePreview } from '@/hooks/use-schedule-preview';
import { browserZone, formatTimestamp } from '@/lib/format';
import { timingMessage } from '@/lib/schedules/jobs';
import { ScheduleRule } from './schedule-rule';

export function ScheduleTime({
  expression,
  timezone,
  onChange,
  onZoneChange,
  timing,
}: {
  expression: string;
  timezone: string;
  onChange: (value: string) => void;
  onZoneChange: (zone: string) => void;
  timing: ReturnType<typeof useSchedulePreview>;
}) {
  const { t } = useI18n();
  const zoneId = useId();
  const { preview, loadError, refresh } = timing;
  const rules = expression.split(';');
  const [keys, setKeys] = useState(() => rules.map((_, i) => i));
  const counter = useRef(keys.length);
  const local = browserZone();
  const compare = timezone !== local;
  const issue = preview?.issue;

  function replace(index: number, count: number, newRules: string[]) {
    if (rules.length - count + newRules.length > 8) {
      toast.error(t('jobs.ruleLimit'));
      return;
    }
    const next = rules.slice();
    const ids = keys.slice();
    next.splice(index, count, ...newRules);
    ids.splice(
      index,
      count,
      ...newRules.map((_, i) => (i === 0 && count ? keys[index] : counter.current++)),
    );
    setKeys(ids);
    onChange(next.join(';'));
  }
  function add() {
    const used = new Set(rules.map((rule) => rule.trim()));
    let hour = 3;
    while (used.has('0 ' + hour + ' * * *')) hour++;
    replace(rules.length, 0, ['0 ' + hour + ' * * *']);
  }

  return (
    <section className="min-w-0 space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={zoneId} className="text-sm font-medium">
          {t('jobs.zone')}
        </label>
        <TimeZoneSelect
          id={zoneId}
          label={t('jobs.zone')}
          value={timezone}
          onChange={onZoneChange}
        />
      </div>
      {rules.map((rule, index) => (
        <ScheduleRule
          key={keys[index]}
          expression={rule}
          number={index + 1}
          invalid={issue?.kind === 'rule' && issue.rule === index + 1}
          onChange={(value) => replace(index, 1, value.split(';'))}
          remove={rules.length > 1 ? () => replace(index, 1, []) : undefined}
        />
      ))}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={add}
          disabled={rules.length >= 8}
        >
          <Plus />
          {t('jobs.addRule')}
        </Button>
        {rules.length > 1 && (
          <span className="flex-1 text-xs text-muted-foreground">{t('jobs.union')}</span>
        )}
      </div>
      <div className="rounded-md bg-muted/50 p-2.5 text-xs" aria-live="polite">
        {loadError ? (
          <div role="alert" className="text-destructive">
            {loadError}
            <Button size="xs" variant="link" onClick={refresh} type="button">
              {t('common.refresh')}
            </Button>
          </div>
        ) : !preview ? (
          t('common.loading')
        ) : issue || !preview.times.length ? (
          <span className="text-destructive">
            {issue ? timingMessage(t, issue) : t('jobs.invalidCron')}
          </span>
        ) : (
          <details className="group/preview">
            <summary className="flex cursor-pointer list-none items-start gap-2 font-medium select-none [&::-webkit-details-marker]:hidden">
              <CaretRight
                weight="bold"
                aria-hidden="true"
                className="mt-0.5 size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 group-open/preview:rotate-90 motion-reduce:transition-none"
              />
              <span className="min-w-0 break-words tabular-nums">
                {t('jobs.preview')} · {preview.local[0]} · {timezone}
                {compare && (
                  <span className="mt-1 block font-normal text-muted-foreground">
                    {formatTimestamp(preview.times[0]).slice(0, 16)} · {local}
                  </span>
                )}
              </span>
            </summary>
            <div
              className={
                'mt-2 grid gap-x-3 gap-y-1 tabular-nums ' +
                (compare ? 'grid-cols-2' : 'grid-cols-1')
              }
            >
              <span className="break-all text-muted-foreground">{timezone}</span>
              {compare && <span className="break-all text-muted-foreground">{local}</span>}
              {preview.times.map((time, i) => (
                <div key={time} className="contents">
                  <time dateTime={new Date(time * 1000).toISOString()}>{preview.local[i]}</time>
                  {compare && (
                    <time dateTime={new Date(time * 1000).toISOString()}>
                      {formatTimestamp(time).slice(0, 16)}
                    </time>
                  )}
                </div>
              ))}
            </div>
            <p className="mt-2 text-muted-foreground">{t('jobs.dst')}</p>
          </details>
        )}
      </div>
    </section>
  );
}
