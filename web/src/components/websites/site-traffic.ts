import type { TrafficLimits } from './types';

export const limitFields = [
  { key: 'site_conn_limit', label: 'wb.siteConcurrency', max: 65535 },
  { key: 'conn_limit', label: 'wb.ipConcurrency', max: 65535 },
  { key: 'rate_kib', label: 'wb.transferRate', max: 1_000_000 },
  { key: 'req_per_sec', label: 'wb.requestRate', max: 1_000_000 },
  { key: 'burst', label: 'wb.burst', max: 1_000_000 },
] as const;

export function trafficLimits(saved?: Partial<TrafficLimits>): TrafficLimits {
  return {
    enabled: false,
    site_conn_limit: 0,
    conn_limit: 0,
    rate_kib: 0,
    req_per_sec: 0,
    burst: 0,
    ...saved,
  };
}

export function limitError(limits: TrafficLimits) {
  if (!limits.enabled) return;
  if (
    limitFields.some(
      ({ key, max }) => !Number.isInteger(limits[key]) || limits[key] < 0 || limits[key] > max,
    )
  )
    return 'wb.limitRange';
  if (limits.burst && !limits.req_per_sec) return 'wb.needRate';
  if (!limitFields.some(({ key }) => limits[key] > 0)) return 'wb.needLimit';
}
