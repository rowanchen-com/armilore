import type { Locale, Translate } from '@/lib/i18n';

export const frequencies = [
  'minutes',
  'hourly',
  'hours',
  'daily',
  'days',
  'weekly',
  'monthly',
  'yearly',
  'custom',
] as const;
export type Frequency = (typeof frequencies)[number];

export function initialFrequency(expression: string): Frequency {
  const [m, h, d, month, w, ...extra] = expression.trim().split(/\s+/);
  if (extra.length || !w) return 'custom';
  if (month === '*' && w === '*' && d === '*') {
    if (h === '*' && (m === '*' || /^\*\/([1-9]|[1-5]\d)$/.test(m))) return 'minutes';
    if (/^\d+$/.test(m) && +m <= 59) {
      if (h === '*') return 'hourly';
      if (/^\*\/([1-9]|1\d|2[0-3])$/.test(h)) return 'hours';
    }
  }
  if (!/^\d+$/.test(m) || +m > 59 || !/^\d+$/.test(h) || +h > 23) return 'custom';
  if (month === '*') {
    if (d === '*' && w === '*') return 'daily';
    if (d === '*' && /^[0-7](,[0-7])*$/.test(w)) return 'weekly';
    if (w === '*' && /^\*\/([1-9]|[12]\d|30)$/.test(d)) return 'days';
  }
  if (w === '*' && /^\d+$/.test(d) && +d > 0 && +d <= 31) {
    if (month === '*') return 'monthly';
    if (/^\d+$/.test(month) && +month > 0 && +month <= 12) return 'yearly';
  }
  return 'custom';
}

export function clockFrom(expression: string) {
  const [m, h, d, month, w] = expression.trim().split(/\s+/);
  const part = (v: string, low: number, high: number, fallback = low) =>
    /^\d+$/.test(v) && +v >= low && +v <= high ? +v : fallback;
  const step = (v: string, high: number, fallback: number) =>
    v?.startsWith('*/') ? part(v.slice(2), 1, high, fallback) : fallback;
  const weekdays = /^[0-7](,[0-7])*$/.test(w) ? w.split(',').map((v) => +v % 7) : [1];
  return {
    hour: part(h, 0, 23),
    minute: part(m, 0, 59),
    weekdays: [...new Set(weekdays)],
    day: part(d, 1, 31),
    month: part(month, 1, 12),
    interval: m === '*' ? 1 : step(m, 59, 15),
    hours: step(h, 23, 2),
    days: step(d, 30, 2),
  };
}

export const two = (value: number) => String(value).padStart(2, '0');

export function ruleLabel(expression: string, t: Translate, locale: Locale): string {
  const mode = initialFrequency(expression);
  if (mode === 'custom') return expression;
  const clock = clockFrom(expression);
  const time = two(clock.hour) + ':' + two(clock.minute);
  const minute = 'HH:' + two(clock.minute);
  switch (mode) {
    case 'minutes':
      return t('jobs.eachMinute', { n: clock.interval });
    case 'hourly':
      return t('jobs.hourly') + ' ' + minute;
    case 'hours':
      return t('jobs.eachHour', { n: clock.hours }) + ' ' + minute;
    case 'daily':
      return t('jobs.daily') + ' ' + time;
    case 'days':
      return t('jobs.eachDay', { n: clock.days }) + ' ' + time;
    case 'monthly':
      return t('jobs.onDay', { n: clock.day }) + ' ' + time;
    case 'yearly': {
      const date = new Date(Date.UTC(2024, clock.month - 1, clock.day));
      if (date.getUTCMonth() + 1 !== clock.month) return expression;
      const text = date.toLocaleDateString(locale, {
        month: 'short',
        day: 'numeric',
        timeZone: 'UTC',
      });
      return t('jobs.yearly') + ' ' + text + ' ' + time;
    }
    case 'weekly': {
      const days = new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' });
      return (
        [1, 2, 3, 4, 5, 6, 0]
          .filter((n) => clock.weekdays.includes(n))
          .map((n) => days.format(Date.UTC(2023, 0, 1 + n)))
          .join(' · ') +
        ' ' +
        time
      );
    }
  }
}
