import { createContext, useContext, useEffect, useEffectEvent, useRef } from 'react';

// The header refreshes the current view without remounting editors or terminals.
export const PageRefreshContext = createContext(0);

export function usePageRefresh(refresh: () => void) {
  const version = useContext(PageRefreshContext);
  const previous = useRef(version);
  const run = useEffectEvent(refresh);
  useEffect(() => {
    if (version === previous.current) return;
    previous.current = version;
    run();
  }, [version]);
}
