import { useSyncExternalStore } from 'react';
import { getBasePath } from './api';
import { isControllerPath } from './agent-target';

const categories = ['tabs', 'pagination', 'refresh', 'search'] as const;
export type PanelCacheCategory = (typeof categories)[number];
const day = 24 * 60 * 60_000;
const durations = { '24h': day, week: 7 * day, month: 30 * day, forever: Infinity };
export type PanelCacheSettings = Record<PanelCacheCategory, boolean> & {
  duration: keyof typeof durations;
};
export const defaultPanelCache: PanelCacheSettings = {
  tabs: true,
  pagination: true,
  refresh: true,
  search: false,
  duration: '24h',
};

// Settings apply to the whole panel, but each user's UI state belongs to a single node.
const base = getBasePath();
const prefix = 'armilore:panel-cache:v1:' + encodeURIComponent(base) + ':';
const settingsKey = prefix + 'settings';
let account = '';
const listeners = new Set<() => void>();

function validSettings(value: unknown): value is PanelCacheSettings {
  if (!value || typeof value !== 'object') return false;
  const obj = value as Record<string, unknown>;
  return categories.every((k) => typeof obj[k] === 'boolean') &&
    typeof obj.duration === 'string' && Object.hasOwn(durations, obj.duration);
}

function load(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null');
  } catch {
    return null;
  }
}

function save(key: string, value: unknown) {
  try {
    if (value === undefined) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage quotas and private browsing must never prevent a control from working.
  }
}

const mirror = load(settingsKey);
let settings = validSettings(mirror) ? mirror : defaultPanelCache;
export const getPanelCacheSettings = () => settings;
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
export function usePanelCacheSettings() {
  return useSyncExternalStore(subscribe, getPanelCacheSettings);
}

export function setPanelCacheAccount(user?: { id: number; username: string }) {
  account = user ? encodeURIComponent(JSON.stringify([user.id, user.username])) : '';
}

export function panelCacheScope() {
  if (!account) return '';
  const { pathname, search } = window.location;
  const params = new URLSearchParams(search);
  const path = base && pathname.startsWith(base + '/') ? pathname.slice(base.length) : pathname;
  const remote = !isControllerPath(path) &&
    (params.has('node') || params.has('binding'));
  const node = remote
    ? encodeURIComponent(JSON.stringify([params.get('node'), params.get('binding')]))
    : 'local';
  return prefix + account + ':' + node + ':';
}

interface Entry {
  category: PanelCacheCategory;
  updatedAt: number;
  value: unknown;
}

function active(raw: unknown): raw is Entry {
  if (!raw || typeof raw !== 'object') return false;
  const item = raw as Entry;
  if (!Number.isFinite(item.updatedAt)) return false;
  const age = Date.now() - item.updatedAt;
  return categories.includes(item.category) && settings[item.category] &&
    age >= 0 && age < durations[settings.duration] &&
    item.value !== undefined;
}

function sweep(removeAll: boolean) {
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (!key?.startsWith(prefix) || key === settingsKey) continue;
      if (removeAll || !active(load(key))) localStorage.removeItem(key);
    }
  } catch {
    // localStorage may be disabled.
  }
}

let lastPrune = 0;

export function prunePanelCache(force = false) {
  if (!force && Date.now() - lastPrune < 60_000) return;
  lastPrune = Date.now();
  sweep(false);
}

export function clearAllPanelUiCache() {
  sweep(true);
}

function applySettings(next: PanelCacheSettings) {
  settings = next;
  prunePanelCache(true);
  for (const notify of listeners) notify();
}

export function setPanelCacheSettings(next: PanelCacheSettings) {
  if (!validSettings(next)) return;
  save(settingsKey, next);
  applySettings(next);
}

window.addEventListener('storage', (event) => {
  if (event.key !== settingsKey && event.key !== null) return;
  const next = load(settingsKey);
  applySettings(validSettings(next) ? next : defaultPanelCache);
});

export function readPanelCache<T>(category: PanelCacheCategory, key: string, scope = panelCacheScope()): T | undefined {
  if (!scope || !settings[category]) return;
  const name = scope + category + ':' + key;
  const entry = load(name);
  if (active(entry) && entry.category === category) return entry.value as T;
  if (entry !== null) save(name, undefined);
}

export function removePanelCache(category: PanelCacheCategory, key: string, scope = panelCacheScope()) {
  if (scope) save(scope + category + ':' + key, undefined);
}

export function writePanelCache<T>(category: PanelCacheCategory, key: string, value: T, scope = panelCacheScope()) {
  if (!scope || !settings[category]) return;
  if (value == null || value === '') {
    removePanelCache(category, key, scope);
    return;
  }
  const name = scope + category + ':' + key;
  const previous = load(name);
  // Merely reopening a page does not renew the lifetime of its preferences.
  if (active(previous) && previous.category === category &&
    JSON.stringify(previous.value) === JSON.stringify(value)) return;
  save(name, { category, updatedAt: Date.now(), value });
}
