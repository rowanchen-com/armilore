export const TOKEN_SCOPES = {
  read: 'set.scopeRead',
  metrics: 'set.scopeMetrics',
  admin: 'set.scopeAdmin',
} as const;

export type TokenScope = keyof typeof TOKEN_SCOPES;

export interface ApiToken {
  id: number;
  name: string;
  owner: string;
  scope: TokenScope;
  enabled: boolean;
  expired: boolean;
  created_at: number;
  expires_at: number;
  allowed_ips: string[];
  last_used_at: number | null;
  last_used_ip: string;
  revision: number;
}

export function tokenSources(value: string) {
  return [
    ...new Set(
      value
        .split(/[\n,，]+/)
        .map((line) => line.trim())
        .filter(Boolean),
    ),
  ];
}
