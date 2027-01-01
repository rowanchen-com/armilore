import type { Translate } from '@/lib/i18n';
import type {
  AppAction,
  AppActionField,
  AppPackage,
  ContainerAdvancedConfig,
  LocalizedText,
} from './types';

export function defaultContainerAdvanced(allowPort = false): ContainerAdvancedConfig {
  return {
    container_name: '',
    allow_port: allowPort,
    specify_ip: '',
    restart_policy: 'unless-stopped',
    cpu_quota: 0,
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

/** Catalog policy for automatic selection. A manual choice remains available. */
export function manualExtension(lines: string[] | undefined, version: string) {
  return !!lines?.includes(version.split('.').slice(0, 2).join('.'));
}

export function actionFieldOptions(app: AppPackage, field: AppActionField): string[] {
  return releaseField(field) ? app.versions : (field.options ?? []);
}

/** A catalog selector chooses the recipe. A free-form tag changes only its image. */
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

/** Keep draft module choices when switching methods, but never submit them for a binary. */
export function buildActionParams(
  fields: AppActionField[],
  values: Record<string, string>,
  container?: ContainerAdvancedConfig,
) {
  const params: Record<string, string> = {};
  for (const field of fields) {
    let value = values[field.key] ?? '';
    if (container && field.key === 'bind') value = container.allow_port ? '0.0.0.0' : '127.0.0.1';
    if (field.key === 'profile' && values.build !== 'source') value = '';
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
    let value = releaseField(field) || field.version_default ? version : (field.default ?? '');
    if (!value && field.required && field.type === 'select') {
      value = actionFieldOptions(app, field)[0] ?? '';
    }
    initial[field.key] = value;
  }
  return initial;
}

const portField = /(?:^|_)port$/i;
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

/** Derive recommendations from the original defaults, even when a newer host snapshot arrives. */
export function suggestPorts(
  fields: AppActionField[],
  defaults: Record<string, string>,
  edits: Record<string, string>,
  installed: string[],
  listening: readonly number[] = [],
) {
  const values = { ...defaults, ...edits };
  const ports = fields.filter(
    (f) =>
      (f.type === 'text' || f.type === 'select') &&
      portField.test(f.key) &&
      validPort(values[f.key]),
  );
  const warnings = new Map<string, number | undefined>();
  if (!ports.length) return { values, warnings };
  const reserved = new Set(listening);
  for (const port of installed) if (validPort(port)) reserved.add(Number(port));
  // An explicit edit wins even if it restores the original value.
  for (const { key } of ports) {
    if (Object.hasOwn(edits, key)) reserved.add(Number(values[key]));
  }
  // Reserve all free defaults before assigning replacements to siblings.
  const conflicts: AppActionField[] = [];
  for (const field of ports) {
    const { key } = field;
    if (Object.hasOwn(edits, key)) continue;
    const port = Number(values[key]);
    if (reserved.has(port)) conflicts.push(field);
    else reserved.add(port);
  }
  for (const field of conflicts) {
    const next = nextFreePort(Number(values[field.key]), reserved, field);
    if (next !== undefined) {
      values[field.key] = String(next);
      reserved.add(next);
    }
  }

  // An installed instance can reserve a port without actually listening on it.
  for (const field of ports) {
    const port = Number(values[field.key]);
    if (listening.includes(port)) warnings.set(field.key, nextFreePort(port, reserved, field));
  }
  return { values, warnings };
}

/** Install and Compose templates use port / *_port for host TCP bindings. */
export function portError(values: Record<string, string>, t: Translate): string {
  const seen = new Set<string>();
  for (const [key, value] of Object.entries(values)) {
    if (!value || !portField.test(key)) continue;
    if (!validPort(value)) return t('apps.portRange');
    if (seen.has(value)) return t('apps.portConflict');
    seen.add(value);
  }
  return '';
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
