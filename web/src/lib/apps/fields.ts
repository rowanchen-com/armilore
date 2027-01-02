import { instancePorts } from './instances';
import type {
  AppAction,
  AppActionField,
  AppPackage,
  ContainerAdvancedConfig,
  InstalledAppInstance,
  LocalizedText,
} from './types';

export function defaultContainerAdvanced(allowPort = false): ContainerAdvancedConfig {
  return {
    container_name: '',
    remark: '',
    allow_port: allowPort,
    specify_ip: '',
    restart_policy: 'unless-stopped',
    cpu_quota: 0,
    cpu_shares: 0,
    blkio_weight: 0,
    memory_limit: 0,
    memory_unit: 'M',
    pull_image: true,
    edit_compose: false,
  };
}

/** Picks `locale` from a manifest label map, preferring English when a non-Chinese translation is missing. */
export function pickLocalized(
  value: LocalizedText | undefined | null,
  locale: string,
  fallback: string,
): string {
  if (!value) return fallback;
  return (
    value[locale] ||
    (!locale.startsWith('zh') && value.en) ||
    value['zh-CN'] ||
    value.en ||
    fallback
  );
}

export function actionFieldOptions(app: AppPackage, field: AppActionField): string[] {
  return releaseField(field) ? app.versions : (field.options ?? []);
}

export function releaseField(field: AppActionField) {
  return field.choices === 'catalog/versions';
}

export function releasePayload(
  version: string,
  selector: AppActionField | undefined,
  values: Record<string, string>,
) {
  const params = { ...values };
  if (selector) delete params[selector.key];
  return { version, params };
}

export function buildActionParams(
  fields: AppActionField[],
  values: Record<string, string>,
  container?: ContainerAdvancedConfig,
) {
  const params: Record<string, string> = {};
  for (const field of fields) {
    let value = values[field.key] ?? '';
    if (container && field.key === 'bind') value = container.allow_port ? '0.0.0.0' : '127.0.0.1';
    params[field.key] = value;
  }
  return params;
}

export function buildInitialFieldValues(
  app: AppPackage,
  action: AppAction | undefined,
  version = app.version,
): Record<string, string> {
  const initial: Record<string, string> = {};
  for (const field of action?.fields ?? []) {
    let value = releaseField(field) ? version : (field.default ?? '');
    if (!value && field.required && field.type === 'select') {
      value = actionFieldOptions(app, field)[0] ?? '';
    }
    initial[field.key] = value;
  }
  return initial;
}

export function isPortField(key: string) {
  return /(?:^|_)port$/i.test(key);
}

export function defaultExternalAccess(fields: AppActionField[], allow = false) {
  return fields.some((f) => f.key === 'bind' && (allow || f.default === '0.0.0.0'));
}

export function occupiedPorts(
  installed: readonly InstalledAppInstance[],
  listening: readonly number[] = [],
  current?: InstalledAppInstance,
) {
  const reserved = new Set(listening);
  // An unchanged mapping belongs to this project, not to a competing service.
  if (current) for (const port of instancePorts(current)) reserved.delete(port);
  for (const instance of installed) {
    if (instance.install_id !== current?.install_id)
      for (const port of instancePorts(instance)) reserved.add(port);
  }
  return reserved;
}

const validPort = (v: string) => /^[1-9]\d{0,4}$/.test(v) && Number(v) <= 65535;

function nextFreePort(port: number, reserved: ReadonlySet<number>, field: AppActionField) {
  if (field.type === 'select') {
    const choices = (field.options ?? [])
      .filter(validPort)
      .map(Number)
      .filter((p) => !reserved.has(p))
      .sort((a, b) => a - b);
    return choices.find((p) => p > port) ?? choices.at(-1);
  }
  for (let p = port + 1; p <= 65535; p++) if (!reserved.has(p)) return p;
  // At the upper bound, search backwards without suggesting a privileged port.
  for (let p = port - 1; p >= 1024; p--) if (!reserved.has(p)) return p;
}

export type PortNotice =
  | { kind: 'range' }
  | { kind: 'suggested'; original: number }
  | { kind: 'duplicate' | 'busy'; next?: number };

/** Derive recommendations from the original defaults, even when a newer host snapshot arrives. */
export function suggestPorts(
  fields: AppActionField[],
  defaults: Record<string, string>,
  edits: Record<string, string>,
  occupied: ReadonlySet<number>,
  extraPorts: ContainerAdvancedConfig['extra_ports'] = [],
  runtime?: string,
) {
  const values = { ...defaults, ...edits };
  const ports = fields.filter(
    (f) => (f.type === 'text' || f.type === 'select') && isPortField(f.key),
  );
  const warnings = new Map<string, PortNotice>();
  let issue: 'apps.portRange' | 'apps.portConflict' | 'runtime.fpmTargetReserved' | undefined;
  // Extra TCP bindings share the host port space with all primary fields.
  // Keep them out of automatic and one-click suggestions, but don't include
  // them in the occupied set returned to the extra mapping editor itself.
  const counts = new Map<number, number>();
  for (const { host, target, protocol } of extraPorts) {
    if (protocol !== 'tcp') continue;
    if (runtime === 'runtime.fastcgi' && target === 9000) issue = 'runtime.fpmTargetReserved';
    if (host > 0) counts.set(host, (counts.get(host) ?? 0) + 1);
  }
  // Keep suggestions stable when editing a sibling. A duplicate typed by the
  // user should produce a conflict, never silently change the other binding.
  const reserved = new Set([...occupied, ...counts.keys()]);
  for (const { key } of ports) {
    if (validPort(defaults[key])) reserved.add(Number(defaults[key]));
  }
  for (const field of ports) {
    if (!validPort(defaults[field.key]) || !occupied.has(Number(defaults[field.key]))) continue;
    const original = Number(defaults[field.key]);
    const next = nextFreePort(original, reserved, field);
    if (next !== undefined) {
      if (!Object.hasOwn(edits, field.key)) {
        values[field.key] = String(next);
        warnings.set(field.key, { kind: 'suggested', original });
      }
      reserved.add(next);
    }
  }

  const mapped = new Set(occupied);
  for (const { key, required } of ports) {
    if (!validPort(values[key])) {
      if (required || values[key]) {
        issue = 'apps.portRange';
        warnings.set(key, { kind: 'range' });
      }
      continue;
    }
    const port = Number(values[key]);
    mapped.add(port);
    counts.set(port, (counts.get(port) ?? 0) + 1);
  }
  const taken = new Set([...mapped, ...counts.keys()]);
  for (const field of ports) {
    if (!validPort(values[field.key])) continue;
    const port = Number(values[field.key]);
    const duplicate = (counts.get(port) ?? 0) > 1;
    if (duplicate) issue ??= 'apps.portConflict';
    if (duplicate || occupied.has(port)) {
      const next = nextFreePort(port, taken, field);
      warnings.set(field.key, { kind: duplicate ? 'duplicate' : 'busy', next });
      if (next !== undefined) taken.add(next);
    }
  }
  return { values, warnings, issue, occupied: mapped };
}

export function generateStrongPassword(length = 16): string {
  if (!Number.isInteger(length) || length < 3 || length > 0xffffffff) {
    throw new RangeError('Invalid password length');
  }
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const words = new Uint32Array(32);
  let index = words.length;
  function draw(bound: number) {
    const range = 2 ** 32;
    const limit = range - (range % bound);
    for (;;) {
      if (index === words.length) {
        crypto.getRandomValues(words);
        index = 0;
      }
      const word = words[index++];
      if (word < limit) return word % bound;
    }
  }
  // Reject whole candidates so every valid password has the same probability.
  let chars: string[];
  do {
    chars = Array.from({ length }, () => alphabet[draw(alphabet.length)]);
  } while (
    !chars.some((c) => /[A-Z]/.test(c)) ||
    !chars.some((c) => /[a-z]/.test(c)) ||
    !chars.some((c) => /[0-9]/.test(c))
  );
  for (let i = chars.length - 1; i > 0; i--) {
    const j = draw(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}
