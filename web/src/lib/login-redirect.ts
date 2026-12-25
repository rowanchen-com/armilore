/** Router state RequireAuth passes to `/login` so the user returns to the page they were on. */
export interface LoginRedirectState {
  from: string;
}

export function loginRedirectState(location: {
  pathname: string;
  search: string;
  hash: string;
}): LoginRedirectState {
  return { from: `${location.pathname}${location.search}${location.hash}` };
}

/** Where to go after signing in: the page recorded in router `state.from`, or the dashboard. */
export function returnPath(state: unknown): string {
  if (typeof state === 'object' && state !== null && 'from' in state) {
    const { from } = state;
    // Only paths inside the app: `//host` would leave it, and `/login` would loop.
    if (
      typeof from === 'string' &&
      from.startsWith('/') &&
      !from.startsWith('//') &&
      !from.startsWith('/login')
    ) {
      return from;
    }
  }
  return '/';
}
