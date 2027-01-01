import { createContext, useContext, type RefObject } from 'react';

// A drawer can contain several independently submitted actions, e.g. task retries.
export const DrawerActions = createContext<RefObject<number> | null>(null);

export function useDrawerAction() {
  const pendingRef = useContext(DrawerActions);
  return async (action: () => Promise<unknown>) => {
    if (!pendingRef) return action();
    pendingRef.current++;
    try {
      return await action();
    } finally {
      pendingRef.current--;
    }
  };
}
