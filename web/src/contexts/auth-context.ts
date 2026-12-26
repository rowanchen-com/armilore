import { createContext } from 'react';

export type Role = 'admin' | 'operator' | 'viewer';

export interface AuthUser {
  id: number;
  username: string;
  role: Role;
  mfa_enabled: boolean;
}

/** Payload of `GET /auth/session`. */
export interface SessionState {
  user: AuthUser;
  version: string;
  entrance: string;
  tls_enabled: boolean;
  dev_mode: boolean;
  locale: string;
}

export type Branding = { name: string; logo: string };
export interface AuthContextValue {
  branding: Branding;
  saveBranding: (value: Branding) => Promise<void>;
  session: SessionState | null;
  loading: boolean;
  /** True when the signed-in user has the `admin` role. */
  isAdmin: boolean;
  refreshSession: () => Promise<void>;
  logout: () => Promise<void>;
}

export const AuthContext = createContext<AuthContextValue | null>(null);
