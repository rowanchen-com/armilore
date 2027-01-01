import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import armiloreLogo from '@/assets/armilore.svg';
import { AuthContext, type Branding, type SessionState } from '@/hooks/use-auth';
import { api, onUnauthorized } from '@/lib/api';
import { clearQueryCache } from '@/lib/query-cache';
import { clearAppLogoCache } from '@/lib/apps/logo-cache';
import {
  getPanelCacheSettings,
  setPanelCacheAccount,
  setPanelCacheSettings,
  type PanelCacheSettings,
} from '@/lib/panel-cache';

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<SessionState | null>(null);
  const setSessionEntrance = useCallback((entrance: string) => {
    setSession((current) => current && { ...current, entrance });
  }, []);
  const [loading, setLoading] = useState(true);
  const generation = useRef(0);

  const [branding, setBranding] = useState<Branding>({ name: 'Armilore', logo: '' });
  useEffect(() => {
    void api
      .get<Branding>('/panel/branding', true)
      .then(setBranding)
      .catch(() => {});
  }, []);
  useEffect(() => {
    const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (icon) {
      icon.type = branding.logo ? 'image/png' : 'image/svg+xml';
      icon.href = branding.logo || armiloreLogo;
    }
  }, [branding]);
  const saveBranding = useCallback(async (value: Branding) => {
    setBranding(await api.put<Branding>('/panel/branding', value));
  }, []);
  const endSession = useCallback(() => {
    generation.current++;
    clearQueryCache();
    clearAppLogoCache();
    setPanelCacheAccount();
    setSession(null);
    setLoading(false);
  }, []);
  const refreshSession = useCallback(async () => {
    const current = ++generation.current;
    try {
      const next = await api.get<SessionState>('/auth/session', true);
      if (generation.current !== current) return false;
      setPanelCacheAccount(next?.user);
      setSession(next);
      if (!next?.user) return false;
      // Use the synchronous mirror for the initial render. A subsequent save or
      // another login takes precedence over this background settings request.
      const mirror = getPanelCacheSettings();
      void api.get<PanelCacheSettings>('/panel/cache', true).then((settings) => {
        if (generation.current === current && getPanelCacheSettings() === mirror) {
          setPanelCacheSettings(settings);
        }
      }).catch(() => {});
      return true;
    } catch {
      if (generation.current === current) endSession();
      return false;
    } finally {
      if (generation.current === current) setLoading(false);
    }
  }, [endSession]);

  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (active) void refreshSession();
    });
    return () => {
      active = false;
    };
  }, [refreshSession]);

  // A 401 means the session expired or was revoked. Dropping it lets RequireAuth send the user
  // to the login page, which brings them back here afterwards.
  useEffect(() => onUnauthorized((silent) => {
    if (silent) clearAppLogoCache();
    else endSession();
  }), [endSession]);

  const logout = useCallback(async () => {
    try {
      await api.post('/auth/logout', {});
    } catch {
      // The session is dropped locally even if the server call fails.
    }
    endSession();
  }, [endSession]);

  const value = useMemo(
    () => ({
      session,
      setSessionEntrance,
      branding,
      saveBranding,
      loading,
      isAdmin: session?.user.role === 'admin',
      refreshSession,
      logout,
    }),
    [branding, saveBranding, session, setSessionEntrance, loading, refreshSession, logout],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
