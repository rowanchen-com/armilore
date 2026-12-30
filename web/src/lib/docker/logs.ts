import { localDateTime } from '@/lib/format';
import type { DetailOptions, DockerList } from './api';

export type LogTools = NonNullable<DockerList['log_tools']>;
export type LogRange = { start: number; end: number };
export type LogQuery = {
  tail: number;
  since: number;
  member: string;
  service: string;
  range?: LogRange;
};
export type LogRequest = { kind: string; target: string; options: DetailOptions };
export type LogDialog = 'range' | 'export';
export type LogResponse = {
  text?: string;
  limited?: boolean;
  truncated?: boolean;
  missing?: boolean;
  error?: string;
};

export function logRequest(
  kind: string,
  target: string,
  query: LogQuery,
  scoped: boolean,
): LogRequest {
  const { member, service, range, tail, since } = query;
  const options: DetailOptions = { tail, since: range ? 0 : since, ...range };
  if (service) {
    options.service = service;
    return { kind: 'compose_service_logs', target, options };
  }
  if (member) {
    if (!scoped) return { kind: 'logs', target: member, options };
    options.member = member;
  }
  return { kind, target, options };
}

export function logRange(start: string, end: string, maxDays: number): LogRange | undefined {
  const a = new Date(start).getTime() / 1000,
    b = new Date(end).getTime() / 1000;
  if (
    !Number.isInteger(a) ||
    !Number.isInteger(b) ||
    a <= 0 ||
    b <= a ||
    b - a > maxDays * 86400 ||
    b > 253402300799
  )
    return;
  // A local time inside a spring-forward gap is silently normalized by Date.
  if (!localDateTime(a).startsWith(start) || !localDateTime(b).startsWith(end)) return;
  return { start: a, end: b };
}

export function describeRange(range: LogRange) {
  const start = localDateTime(range.start).replace('T', ' ');
  const end = localDateTime(range.end).replace('T', ' ');
  return start + ' → ' + (start.slice(0, 10) === end.slice(0, 10) ? end.slice(11) : end);
}
