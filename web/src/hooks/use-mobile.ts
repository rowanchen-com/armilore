import { useSyncExternalStore } from 'react';

/** Matches the mobile density tier in `styles/globals.css` (`width < 640px`). */
const MOBILE_QUERY = '(width < 640px)';

function subscribe(onChange: () => void) {
  const media = window.matchMedia(MOBILE_QUERY);
  media.addEventListener('change', onChange);
  return () => media.removeEventListener('change', onChange);
}

function getSnapshot() {
  return window.matchMedia(MOBILE_QUERY).matches;
}

export function useIsMobile() {
  return useSyncExternalStore(subscribe, getSnapshot);
}
