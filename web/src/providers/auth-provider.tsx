import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';

import armiloreLogo from '@/assets/armilore.svg';
import { AuthContext, type Branding, type SessionState } from '@/contexts/auth-context';
import { api, onUnauthorized } from '@/lib/api';

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<SessionState | null>(null);
  const [loading, setLoading] = useState(true);

  const [branding, setBranding] = useState<Branding>({ name: 'Armilore', logo: '' });
  useEffect(() => {
    void api
      .get<Branding>('/panel/branding', true)
      .then(setBranding)
      .catch(() => {});
  }, []);
  useEffect(() => {
    document.title = branding.name;
    const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (icon) {
      icon.type = branding.logo ? 'image/png' : 'image/svg+xml';
      icon.href = branding.logo || armiloreLogo;
    }
  }, [branding]);
  const saveBranding = useCallback(async (value: Branding) => {
    setBranding(await api.put<Branding>('/panel/branding', value));
  }, []);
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
      branding,
      saveBranding,
      loading,
      isAdmin: session?.user.role === 'admin',
      refreshSession,
      logout,
    }),
    [branding, saveBranding, session, loading, refreshSession, logout],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
