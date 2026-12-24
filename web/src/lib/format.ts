import type { Locale } from '@/lib/i18n';

export function formatBytes(bytes: number, decimals = 1): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const value = bytes / Math.pow(1024, i);
  return `${value.toFixed(i === 0 ? 0 : decimals)} ${units[i]}`;
}

export function formatSpeed(bytesPerSec: number): string {
  return `${formatBytes(bytesPerSec, 1)}/s`;
}

const UPTIME_UNITS: Record<Locale, { day: string; hour: string; minute: string }> = {
  'zh-CN': { day: ' 天', hour: ' 小时', minute: ' 分钟' },
  'zh-TW': { day: ' 天', hour: ' 小時', minute: ' 分鐘' },
  en: { day: 'd', hour: 'h', minute: 'm' },
};

export function formatUptime(secs: number, locale: Locale): string {
  if (!secs || secs < 0) return '—';
  const units = UPTIME_UNITS[locale];
  const days = Math.floor(secs / 86400);
  const hours = Math.floor((secs % 86400) / 3600);
  const minutes = Math.floor((secs % 3600) / 60);
  const parts: string[] = [];
  if (days > 0) parts.push(`${days}${units.day}`);
  if (hours > 0) parts.push(`${hours}${units.hour}`);
  parts.push(`${minutes}${units.minute}`);
  return parts.join(' ');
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
