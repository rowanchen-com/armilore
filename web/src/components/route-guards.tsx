import type { ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router';

import { useAuth } from '@/hooks/use-auth';
import { loginRedirectState, returnPath } from '@/lib/login-redirect';

/**
 * Renders children only for signed-in users. Everyone else goes to the login page, which returns
 * them to the current page after signing in.
 */
export function RequireAuth({ children }: { children: ReactNode }) {
  const { branding, session, loading } = useAuth();
  const location = useLocation();
  if (loading) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-background text-base text-muted-foreground">
        {branding.name}…
      </div>
    );
  }
  if (!session) return <Navigate to="/login" replace state={loginRedirectState(location)} />;
  return children;
}

/** Renders children only for signed-out users; a signed-in user goes to the page they came from. */
export function GuestOnly({ children }: { children: ReactNode }) {
  const { session, loading } = useAuth();
  const location = useLocation();
  if (loading) return null;
  if (session) return <Navigate to={returnPath(location.state)} replace />;
  return children;
}

/** Route gate for admin-only pages; other roles are sent back to the dashboard. */
export function AdminOnly({ children }: { children: ReactNode }) {
  const { isAdmin } = useAuth();
  if (!isAdmin) return <Navigate to="/" replace />;
  return children;
}
