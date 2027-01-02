export const storageKinds = {
  s3: 'S3',
  minio: 'MinIO',
  obs: 'Huawei OBS',
  b2: 'Backblaze B2',
  kodo: 'Qiniu Kodo',
  ftp: 'FTP',
  oss: 'Aliyun OSS',
  cos: 'Tencent COS',
  r2: 'Cloudflare R2',
  webdav: 'WebDAV',
  sftp: 'SFTP',
};

export type StorageKind = keyof typeof storageKinds;

export interface StorageTarget {
  id: number;
  revision: number;
  name: string;
  kind: StorageKind;
  endpoint: string;
  bucket: string;
  region: string;
  prefix: string;
  username: string;
  extra: { port?: number; identity_file?: string; virtual_host?: boolean; password_auth?: boolean };
  has_secret: boolean;
  schedules: number;
  copies: number;
}

export function linkedTarget(target: StorageTarget) {
  return target.schedules > 0 || target.copies > 0;
}

export function targetAddress(target: StorageTarget) {
  if (target.kind !== 'sftp' && target.kind !== 'ftp') return target.endpoint;
  const host = target.endpoint.includes(':') ? `[${target.endpoint}]` : target.endpoint;
  return `${target.username}@${host}:${target.extra.port ?? 22}`;
}

/** On paste, split an explicit port into the visible port field. Bare IPv6
 * addresses are left intact, including a numeric final group. */
export function sftpAddress(text: string) {
  const host = text
    .trim()
    .replace(/^sftp:\/\//i, '')
    .replace(/\/$/, '');
  const parts = /^(?:\[([^\]]+)\]|([^:/@\s]+)):(\d{1,5})$/i.exec(host);
  if (parts) return { endpoint: parts[1] ?? parts[2], port: Number(parts[3]) };
  return { endpoint: host.replace(/^\[([a-f\d:]+)\]$/i, '$1') };
}

export function newStorage(kind: StorageKind) {
  return {
    kind,
    name: '',
    endpoint: '',
    bucket: '',
    region: kind === 'r2' ? 'auto' : kind === 's3' ? 'us-east-1' : '',
    prefix: kind === 'sftp' ? '/var/backups/armilore' : 'armilore',
    username: '',
    secret: '',
    port: kind === 'ftp' ? '21' : '22',
    passwordAuth: false,
    keyFile: '',
    virtualHost: kind === 'oss' || kind === 'cos',
  };
}

export function editStorage(target: StorageTarget) {
  return {
    kind: target.kind,
    name: target.name,
    endpoint: target.endpoint,
    bucket: target.bucket,
    region: target.region,
    prefix: target.prefix,
    username: target.username,
    secret: '',
    port: String(target.extra.port ?? 22),
    passwordAuth: !!target.extra.password_auth,
    keyFile: target.extra.identity_file ?? '',
    virtualHost: !!target.extra.virtual_host,
  };
}
