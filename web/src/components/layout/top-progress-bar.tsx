import { useEffect, useSyncExternalStore } from 'react';

import { Spinner } from '@/components/ui/spinner';
import {
  beginTopProgress,
  getTopProgressSnapshot,
  subscribeTopProgress,
} from '@/lib/top-progress';
import { cn } from '@/lib/utils';

/** Full-browser top progress bar spanning the entire viewport above sidebar and header. */
export function TopProgressBar() {
  const { visible, progress, finishing } = useSyncExternalStore(
    subscribeTopProgress,
    getTopProgressSnapshot,
    getTopProgressSnapshot,
  );

  if (!visible) return null;

  return (
    <div
      aria-hidden
      className={cn(
        'pointer-events-none fixed inset-x-0 top-0 z-[100] h-[2.5px] overflow-hidden transition-opacity duration-200 motion-reduce:hidden',
        finishing ? 'opacity-0' : 'opacity-100',
      )}
    >
      <div
        className="h-full origin-left bg-gradient-to-r from-primary/70 via-primary to-primary shadow-[0_0_8px_color-mix(in_srgb,var(--primary)_50%,transparent)] transition-transform duration-180 ease-out"
        style={{ transform: `scaleX(${Math.max(0, Math.min(1, progress / 100))})` }}
      />
    </div>
  );
}

/** Minimal Suspense fallback that also keeps the browser-top progress bar active until loaded. */
export function SuspenseProgress({ label }: { label?: string }) {
  useEffect(() => beginTopProgress(), []);
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label={label}
      className="flex min-h-48 items-center justify-center gap-2 text-sm text-muted-foreground"
    >
      <Spinner className="size-4 text-primary/80" />
    </div>
  );
}
