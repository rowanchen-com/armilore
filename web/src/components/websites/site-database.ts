import { generateStrongPassword } from '@/lib/apps/fields';
import { connectionOf, profileTarget, type SqlProfile } from '@/lib/databases/profiles';
import {
  accountValues,
  emptyAccount,
  sqlIdentifier,
  type AccountDraft,
} from '@/lib/databases/sql-account';

export type NewDatabase = {
  mode: 'new';
  target?: SqlProfile;
  name?: string;
  charset: string;
  account: AccountDraft | null;
};
export type SiteDatabase =
  | NewDatabase
  | { mode: 'existing'; profile: string; name: string; target?: SqlProfile }
  | null;

export function newSiteAccount(target?: SqlProfile): AccountDraft {
  const remote =
    target?.engine === 'mysql' &&
    !['localhost', '127.0.0.1', '::1'].includes(target.host.toLowerCase());
  return {
    ...emptyAccount,
    source: remote ? 'address' : 'localhost',
    privilege: 'all',
    password: target ? generateStrongPassword(24) : '',
  };
}

// Suggested values follow the domain until the operator edits each individual field.
export function databaseFields(draft: NewDatabase, domain: string) {
  const mysql = draft.target?.engine === 'mysql';
  const suggestion = domain
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/^\d/, 'site_$&');
  const max = mysql ? 64 : 63;
  const name = draft.name ?? suggestion.slice(0, max);
  const suggested = name.trim().slice(0, mysql ? 32 : 63);
  const validName = sqlIdentifier(name, max);
  return { name, max, validName, suggested, mysql };
}

export function databaseRequest(draft: SiteDatabase, domain: string) {
  if (!draft) return { valid: true, database: null };
  if (draft.mode === 'existing') {
    const { profile, name } = draft;
    return {
      valid: !!profile && !!name.trim(),
      database: {
        profile,
        name: name.trim(),
        expected: draft.target && connectionOf(draft.target),
      },
    };
  }
  const { target, account } = draft;
  if (!target) return { valid: false, database: null };
  const { name, validName, suggested, mysql } = databaseFields(draft, domain);
  const credentials = account && accountValues(target, account, suggested);
  return {
    valid: validName && (!credentials || credentials.valid),
    database: null,
    create_database: {
      ...profileTarget(target),
      database: name.trim(),
      charset: mysql ? draft.charset : undefined,
      account: credentials?.body,
    },
  };
}
