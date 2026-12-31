import { useEffect, type ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router';

import { Spinner } from '@/components/ui/spinner';
import { useAuth } from '@/hooks/use-auth';
import { loginRedirectState, returnPath } from '@/lib/auth/redirect';
import { beginTopProgress } from '@/lib/top-progress';

function BootSplash({ name }: { name: string }) {
  useEffect(() => beginTopProgress(), []);
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex h-dvh w-screen flex-col items-center justify-center gap-3 bg-background text-muted-foreground"
    >
      <div className="flex items-center gap-2.5 text-sm font-medium text-foreground">
        <Spinner className="size-4 text-primary" />
        <span>{name}</span>
      </div>
    </div>
  );
}

/**
 * Renders children only for signed-in users. Everyone else goes to the login page, which returns
 * them to the current page after signing in.
 */
export function RequireAuth({ children }: { children: ReactNode }) {
  const { branding, session, loading } = useAuth();
  const location = useLocation();
  if (loading) return <BootSplash name={branding.name} />;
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
