import { createContext, useContext } from 'react';

type Role = 'admin' | 'operator' | 'viewer';

interface AuthUser {
  id: number;
  username: string;
  role: Role;
  mfa_enabled: boolean;
}

/** Payload of `GET /auth/session`. */
export interface SessionState {
  user: AuthUser;
  client_ip: string;
  version: string;
  build_id: string | null;
  source_url: string;
  entrance: string;
  tls_enabled: boolean;
  locale: string;
}

export type Branding = { name: string; logo: string };
interface AuthContextValue {
  branding: Branding;
  saveBranding: (value: Branding) => Promise<void>;
  session: SessionState | null;
  setSessionEntrance: (entrance: string) => void;
  loading: boolean;
  /** True when the signed-in user has the `admin` role. */
  isAdmin: boolean;
  refreshSession: () => Promise<boolean>;
  logout: () => Promise<void>;
}

export const AuthContext = createContext<AuthContextValue | null>(null);

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used inside AuthProvider');
  return context;
}
