import { useLayoutEffect, useState } from 'react';

// Keep the last rendered value while its exit animation runs. A new session
// gets a fresh key even if it opens before the previous timeout fires.
export function useRetainedValue<T>(value: T | null, delayMs = 200) {
  const open = value !== null;
  const [state, setState] = useState({ value, open, key: 0 });
  if (open !== state.open || (open && !Object.is(value, state.value))) {
    setState({
      value: value ?? state.value,
      open,
      key: state.key + Number(open && !state.open),
    });
  }

  const exiting = !open && state.value !== null;
  useLayoutEffect(() => {
    if (!exiting) return;
    const finish = () =>
      setState((last) => (last.open || last.key !== state.key ? last : { ...last, value: null }));
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      finish();
      return;
    }
    const timer = window.setTimeout(finish, delayMs);
    return () => window.clearTimeout(timer);
  }, [exiting, delayMs, state.key]);
  return state;
}
