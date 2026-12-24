import type { ReactNode } from 'react';
import { Navigate } from 'react-router';

import { useAuth } from '@/hooks/use-auth';

/** Renders children only for signed-in users; everyone else goes to the login page. */
export function RequireAuth({ children }: { children: ReactNode }) {
  const { session, loading } = useAuth();
  if (loading) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-background text-base text-muted-foreground">
        Armilore...
      </div>
    );
  }
  if (!session) return <Navigate to="/login" replace />;
  return children;
}

/** Renders children only for signed-out users; a signed-in user is sent to the dashboard. */
export function GuestOnly({ children }: { children: ReactNode }) {
  const { session, loading } = useAuth();
  if (loading) return null;
  if (session) return <Navigate to="/" replace />;
  return children;
}

/** Route gate for admin-only pages; other roles are sent back to the dashboard. */
export function AdminOnly({ children }: { children: ReactNode }) {
  const { isAdmin } = useAuth();
  if (!isAdmin) return <Navigate to="/" replace />;
  return children;
}
