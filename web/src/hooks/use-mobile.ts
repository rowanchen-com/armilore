import { useSyncExternalStore } from 'react';

function mediaQuery(query: string) {
  function subscribe(onChange: () => void) {
    const media = window.matchMedia(query);
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }
  const getSnapshot = () => window.matchMedia(query).matches;
  return function useMediaQuery() {
    return useSyncExternalStore(subscribe, getSnapshot);
  };
}

/** Switch the shell to a drawer before the sidebar crowds the workspace. */
export const useIsMobile = mediaQuery('(width < 900px)');
export const useMediumScreen = mediaQuery('(min-width: 48rem)');
