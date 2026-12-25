import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';

import { AuthContext, type SessionState } from '@/contexts/auth-context';
import { api, onUnauthorized } from '@/lib/api';

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<SessionState | null>(null);
  const [loading, setLoading] = useState(true);

  const refreshSession = useCallback(
    () =>
      api
        .get<SessionState>('/auth/session', true)
        .then(setSession)
        .catch(() => setSession(null))
        .finally(() => setLoading(false)),
    [],
  );

  useEffect(() => {
    void refreshSession();
  }, [refreshSession]);

  // A 401 means the session expired or was revoked. Dropping it lets RequireAuth send the user
  // to the login page, which brings them back here afterwards.
  useEffect(() => onUnauthorized(() => setSession(null)), []);

  const logout = useCallback(async () => {
    try {
      await api.post('/auth/logout', {});
    } catch {
      // The session is dropped locally even if the server call fails.
    }
    setSession(null);
  }, []);

  const value = useMemo(
    () => ({
      session,
      loading,
      isAdmin: session?.user.role === 'admin',
      refreshSession,
      logout,
    }),
    [session, loading, refreshSession, logout],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
