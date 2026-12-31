import type { StreamUpstream } from './types';

export function newStreamUpstream(): StreamUpstream {
  return {
    server: '',
    weight: 1,
    strategy: 'primary',
    max_fails: 3,
    fail_timeout: 10,
    fail_timeout_unit: 's',
    max_conns: 0,
  };
}

export const streamNumberFields = [
  { key: 'weight', label: 'web.streamWeight', min: 1, max: 65_535 },
  { key: 'max_fails', label: 'web.streamMaxFails', min: 0, max: 65_535 },
  { key: 'fail_timeout', label: 'web.streamFailTimeout', min: 1, max: 86_400 },
  { key: 'max_conns', label: 'web.streamMaxConns', min: 0, max: 4_294_967_295 },
] as const;

export function validStreamNumber(
  value: number,
  { min, max }: (typeof streamNumberFields)[number],
) {
  return Number.isInteger(value) && value >= min && value <= max;
}
