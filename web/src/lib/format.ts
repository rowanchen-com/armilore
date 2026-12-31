import type { Translate } from '@/lib/i18n';

// datetime-local has no offset. Calculate the offset for the chosen date, including DST.
export function localDateTime(seconds: number) {
  const date = new Date(seconds * 1000);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 19);
}

export function browserZone() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

export function formatAddress(host: string, port: number) {
  if (!port) return host;
  const address = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  return `${address}:${port}`;
}

export function formatDecimal(value: number, maxDecimals = 2): string {
  if (!Number.isFinite(value)) return '0';
  return Number(value.toFixed(maxDecimals)).toFixed(maxDecimals);
}

export function formatPercent(value: number, maxDecimals = 2): string {
  if (!Number.isFinite(value)) return '0.00%';
  return `${Number(value.toFixed(maxDecimals)).toFixed(maxDecimals)}%`;
}

export function formatBytes(bytes: number, decimals = 2): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1) return `${bytes.toFixed(decimals)} B`;
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
  const i = Math.max(0, Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024))));
  const value = bytes / Math.pow(1024, i);
  return `${value.toFixed(i === 0 ? 0 : decimals)} ${units[i]}`;
}

export function formatSpeed(bytesPerSec: number): string {
  return `${formatBytes(bytesPerSec, 2)}/s`;
}

export function formatRemaining(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  return [Math.floor(minutes / 60), minutes % 60, seconds % 60]
    .map((part) => String(part).padStart(2, '0'))
    .join(':');
}

/** Uptime in days, hours and minutes, with the unit words of the current locale (`3d 4h 12m`). */
export function formatUptime(secs: number, t: Translate, maxUnits = 3): string {
  if (!secs || secs < 0) return '—';
  const days = Math.floor(secs / 86400);
  const hours = Math.floor((secs % 86400) / 3600);
  const minutes = Math.floor((secs % 3600) / 60);
  const parts: string[] = [];
  if (days > 0) parts.push(t('common.durationDays', { count: days }));
  if (hours > 0) parts.push(t('common.durationHours', { count: hours }));
  parts.push(t('common.durationMinutes', { count: minutes }));
  return parts.slice(0, maxUnits).join(' ');
}

const pad = (n: number) => String(n).padStart(2, '0');

/** `YYYY-MM-DD HH:mm:ss` in local time for a Unix timestamp in seconds. */
export function formatTimestamp(ts: number | null | undefined): string {
  if (!ts) return '—';
  const d = new Date(ts * 1000);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** `HH:mm:ss` in local time for a Unix timestamp in seconds. */
export function formatShortTime(ts: number): string {
  const d = new Date(ts * 1000);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
