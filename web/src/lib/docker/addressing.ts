import { canonicalIp } from '@/lib/network';
import type { MessageKey } from '@/lib/i18n';
import type { NetworkPool } from './resources';

export type AddressDraft = { subnet: string; gateway: string; range: string };
export const emptyPool: AddressDraft = { subnet: '', gateway: '', range: '' };

// URL canonicalization has already expanded any IPv4 tail in an IPv6 literal.
function address(raw: string, v6: boolean) {
  const ip = canonicalIp(raw.trim());
  if (!ip || ip.includes(':') !== v6) return;
  if (!v6) return ip.split('.').reduce((value, octet) => (value << 8n) + BigInt(octet), 0n);
  const [left, right] = ip.split('::');
  const head = left ? left.split(':') : [];
  const tail = right ? right.split(':') : [];
  const words = [...head, ...Array<string>(8 - head.length - tail.length).fill('0'), ...tail];
  return words.reduce((value, word) => (value << 16n) + BigInt('0x' + word), 0n);
}

function subnet(raw: string, v6: boolean) {
  const match = /^([^\s/]+)\/(\d{1,3})$/.exec(raw.trim());
  if (!match) return;
  const start = address(match[1], v6);
  const bits = (v6 ? 128 : 32) - Number(match[2]);
  if (start === undefined || bits < 0) return;
  const size = 1n << BigInt(bits);
  if (start % size !== 0n) return;
  return { start, size, contains: (value: bigint) => value >= start && value < start + size };
}

export function poolIssues(values: AddressDraft, v6: boolean) {
  const issues: Partial<Record<keyof AddressDraft, MessageKey>> = {};
  const block = subnet(values.subnet, v6);
  if (!block) {
    if (values.subnet.trim()) issues.subnet = 'dk.invalidSubnet';
    else if (values.gateway.trim() || values.range.trim()) issues.subnet = 'dk.needSubnet';
    return issues;
  }
  if (values.gateway.trim()) {
    const gateway = address(values.gateway, v6);
    if (gateway === undefined || !block.contains(gateway)) issues.gateway = 'dk.invalidGateway';
  }
  if (values.range.trim()) {
    const pool = subnet(values.range, v6);
    if (!pool || pool.size > block.size || !block.contains(pool.start))
      issues.range = 'dk.invalidPool';
  }
  return issues;
}

export function endpointIssue(
  raw: string,
  v6: boolean,
  pools?: NetworkPool[],
): MessageKey | undefined {
  if (!raw.trim()) return;
  const ip = address(raw, v6);
  if (ip === undefined) return 'dk.invalidAddress';
  const blocks = pools
    ?.map((pool) => subnet(pool.Subnet ?? '', v6))
    .filter((block) => block !== undefined);
  if (blocks?.length && !blocks.some((block) => block.contains(ip))) return 'dk.addressOutside';
  if (pools?.some((pool) => address(pool.Gateway ?? '', v6) === ip)) return 'dk.addressGateway';
}
