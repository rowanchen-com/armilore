import { canonicalIp } from '@/lib/network';
import type { Connection } from './profiles';

export type AccountDraft = {
  username?: string;
  password: string;
  source: string;
  address: string;
  privilege: string;
};

export const emptyAccount: AccountDraft = {
  password: '',
  source: 'localhost',
  address: '',
  privilege: 'readonly',
};

export function sqlIdentifier(value: string, max: number) {
  return /^[a-z][a-z0-9_]*$/i.test(value.trim()) && value.trim().length <= max;
}

export function validSqlPassword(password: string) {
  const bytes = new TextEncoder().encode(password).length;
  return bytes >= 8 && bytes <= 128 && !/['\\\p{Cc}]/u.test(password);
}
export function accountValues(
  profile: Pick<Connection, 'engine'>,
  draft: AccountDraft,
  suggested = '',
  ipOnly = false,
) {
  const { username = suggested, password, source, address, privilege } = draft;
  const mysql = profile.engine === 'mysql';
  const max = mysql ? 32 : 63;
  const host =
    source === 'address' ? (ipOnly ? (canonicalIp(address.trim()) ?? '') : address.trim()) : source;
  const validPassword = validSqlPassword(password);
  const reserved = (mysql ? /^(root|mysql|mariadb|rdsadmin)$/i : /^(postgres$|public$|pg_)/i).test(
    username.trim(),
  );
  const validUser = sqlIdentifier(username, max) && !reserved;
  const validHost = !mysql || source !== 'address' || /^[a-z0-9.:-]{1,255}$/i.test(host);

  return {
    max,
    validPassword,
    validUser,
    validHost,
    reserved,
    valid: validUser && validPassword && validHost,
    body: { username: username.trim(), password, host: mysql ? host : undefined, privilege },
  };
}

export interface SqlAccount {
  username: string;
  host: string | null;
  role_id: number | null;
  superuser: boolean;
  login: boolean | null;
  protected: boolean;
}

export function accountName(user: SqlAccount) {
  return user.host == null ? user.username : user.username + '@' + user.host;
}
