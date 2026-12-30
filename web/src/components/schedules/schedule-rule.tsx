import { useId, useState } from 'react';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/hooks/use-i18n';

import {
  frequencies,
  type Frequency,
  initialFrequency,
  clockFrom,
  two,
} from '@/lib/schedules/rules';

export function ScheduleRule({
  expression,
  onChange,
  invalid,
  number,
  remove,
}: {
  expression: string;
  onChange: (value: string) => void;
  invalid: boolean;
  number: number;
  remove?: () => void;
}) {
  const { t, locale } = useI18n();
  const field = useId();
  const [mode, setMode] = useState(() => initialFrequency(expression));
  const [clock, setClock] = useState(() => clockFrom(expression));

  function change(next: Frequency, patch: Partial<typeof clock> = {}) {
    const value = { ...(mode === 'custom' ? clockFrom(expression) : clock), ...patch };
    setClock(value);
    setMode(next);
    const { hour, minute, day, month, weekdays, interval, hours, days } = value;
    const rules = {
      minutes: (interval === 1 ? '*' : '*/' + interval) + ' * * * *',
      hourly: `${minute} * * * *`,
      hours: `${minute} */${hours} * * *`,
      daily: `${minute} ${hour} * * *`,
      days: `${minute} ${hour} */${days} * *`,
      weekly: `${minute} ${hour} * * ${weekdays.join(',')}`,
      monthly: `${minute} ${hour} ${day} * *`,
      yearly: `${minute} ${hour} ${day} ${month} *`,
      custom: expression,
    };
    onChange(rules[next]);
  }
  const weekdayFormat = new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' });
  const monthFormat = new Intl.DateTimeFormat(locale, { month: 'short', timeZone: 'UTC' });
  const maxDay = mode === 'yearly' ? new Date(Date.UTC(2024, clock.month, 0)).getUTCDate() : 31;
  return (
    <div className="min-w-0 space-y-2">
      <div className="flex items-center gap-2">
        <label htmlFor={field} className="mr-auto text-sm font-medium">
          {t('jobs.frequency')}
          {remove ? ' · ' + number : ''}
        </label>
        {mode !== 'custom' && (
          <button
            type="button"
            onClick={() => change('custom')}
            className="rounded bg-muted px-2 py-1 font-mono text-xs hover:bg-accent"
            title={t('jobs.custom')}
          >
            {expression}
          </button>
        )}
        {remove && (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            onClick={remove}
            aria-label={t('jobs.removeRule', { number })}
          >
            {t('common.delete')}
          </Button>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        <NativeSelect
          id={field}
          value={mode}
          wrapperClassName="min-w-28 flex-1"
          onChange={(e) => change(e.target.value as Frequency)}
        >
          {frequencies.map((kind) => (
            <NativeSelectOption key={kind} value={kind}>
              {t(`jobs.${kind}`)}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        {(mode === 'minutes' || mode === 'hours' || mode === 'days') && (
          <NativeSelect
            value={mode === 'minutes' ? clock.interval : clock[mode]}
            wrapperClassName="min-w-24 flex-1"
            aria-label={t(`jobs.${mode}`)}
            onChange={(e) =>
              change(mode, { [mode === 'minutes' ? 'interval' : mode]: +e.target.value })
            }
          >
            {Array.from(
              { length: mode === 'minutes' ? 59 : mode === 'hours' ? 23 : 30 },
              (_, i) => i + 1,
            ).map((n) => (
              <NativeSelectOption key={n} value={n}>
                {n} {mode === 'minutes' ? 'min' : mode === 'hours' ? 'h' : 'd'}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        )}
        {mode === 'yearly' && (
          <NativeSelect
            value={clock.month}
            wrapperClassName="min-w-20 flex-1"
            aria-label={t('jobs.month')}
            onChange={(e) => change(mode, { month: +e.target.value })}
          >
            {Array.from({ length: 12 }, (_, i) => (
              <NativeSelectOption key={i} value={i + 1}>
                {monthFormat.format(Date.UTC(2024, i, 1))}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        )}
        {(mode === 'monthly' || mode === 'yearly') && (
          <NativeSelect
            value={clock.day}
            wrapperClassName="w-20"
            aria-label={t('jobs.day')}
            onChange={(e) => change(mode, { day: +e.target.value })}
          >
            {Array.from({ length: 31 }, (_, i) => i + 1).map((n) => (
              <NativeSelectOption key={n} value={n}>
                {n}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        )}
        {(mode === 'hourly' || mode === 'hours') && (
          <NativeSelect
            value={clock.minute}
            wrapperClassName="min-w-24 flex-1"
            aria-label={t('jobs.hourly')}
            onChange={(e) => change(mode, { minute: +e.target.value })}
          >
            {Array.from({ length: 60 }, (_, i) => i).map((n) => (
              <NativeSelectOption key={n} value={n}>
                HH:{two(n)}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        )}
        {(mode === 'weekly' ||
          mode === 'daily' ||
          mode === 'days' ||
          mode === 'monthly' ||
          mode === 'yearly') && (
          <Input
            aria-label={t('jobs.runTime')}
            required
            type="time"
            className="w-32"
            value={two(clock.hour) + ':' + two(clock.minute)}
            onChange={(e) => {
              if (!e.target.value) return;
              const [hour, minute] = e.target.value.split(':').map(Number);
              change(mode, { hour, minute });
            }}
          />
        )}
        {mode === 'custom' && (
          <Input
            value={expression}
            onChange={(e) => onChange(e.target.value)}
            maxLength={128}
            aria-invalid={invalid}
            aria-label={t('jobs.cron')}
            placeholder="0 3 * * *"
            required
            className="min-w-40 flex-[2] font-mono"
          />
        )}
      </div>

      {mode === 'weekly' && (
        <div className="flex flex-wrap gap-1" role="group" aria-label={t('jobs.weekly')}>
          {[1, 2, 3, 4, 5, 6, 0].map((n) => {
            const selected = clock.weekdays.includes(n);
            return (
              <Button
                key={n}
                size="sm"
                type="button"
                variant={selected ? 'default' : 'outline'}
                className="min-w-10 flex-1"
                aria-pressed={selected}
                aria-disabled={selected && clock.weekdays.length === 1}
                onClick={() => {
                  if (selected && clock.weekdays.length === 1) return;
                  const weekdays = selected
                    ? clock.weekdays.filter((d) => d !== n)
                    : [...clock.weekdays, n].sort((a, b) => a - b);
                  change('weekly', { weekdays });
                }}
              >
                {weekdayFormat.format(Date.UTC(2023, 0, 1 + n))}
              </Button>
            );
          })}
        </div>
      )}
      {mode === 'monthly' && clock.day > 28 && (
        <p className="text-xs text-muted-foreground">{t('jobs.skipShort')}</p>
      )}
      {mode === 'yearly' && clock.day > maxDay && (
        <p role="alert" className="text-xs text-destructive">
          {t('jobs.invalidCron')}
        </p>
      )}
      {mode === 'yearly' && clock.month === 2 && clock.day === 29 && (
        <p className="text-xs text-muted-foreground">{t('jobs.leapDay')}</p>
      )}
      {mode === 'days' && <p className="text-xs text-muted-foreground">{t('jobs.dayReset')}</p>}
      {mode === 'hours' && <p className="text-xs text-muted-foreground">{t('jobs.hourReset')}</p>}
    </div>
  );
}
