import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import {
  appLogoGeneration,
  getCachedAppLogo,
  loadAppLogo,
  markInvalidAppLogo,
  subscribeAppLogoCache,
} from '@/lib/apps/logo-cache';
import { cn } from '@/lib/utils';

interface AppLogoProps {
  appId: string | null;
  alt: string;
  className?: string;
  fallback?: ReactNode;
}

export function AppLogo({ appId, alt, className, fallback = null }: AppLogoProps) {
  const generation = useSyncExternalStore(subscribeAppLogoCache, appLogoGeneration);
  const [result, setResult] = useState<{ id: string; generation: number; src: string | null }>();
  const loaded = result?.id === appId && result.generation === generation ? result : undefined;
  const cached = appId ? getCachedAppLogo(appId) : null;
  const src = cached === undefined ? loaded?.src : cached;

  useEffect(() => {
    if (!appId || src !== undefined || generation !== appLogoGeneration()) return;
    let active = true;
    void loadAppLogo(appId).then((url) => {
      if (active) setResult({ id: appId, generation, src: url });
    });
    return () => {
      active = false;
    };
  }, [appId, generation, src]);

  if (!appId || src === null) return fallback;
  if (!src) return null;
  return (
    <img
      src={src}
      alt={alt}
      className={cn(className, loaded && 'motion-safe:animate-in motion-safe:fade-in-0')}
      onError={() => {
        markInvalidAppLogo(appId, src);
        setResult({ id: appId, generation, src: null });
      }}
    />
  );
}
