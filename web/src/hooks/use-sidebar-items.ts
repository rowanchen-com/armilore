import { useSyncExternalStore } from 'react';
import { getVisibleNavGroups } from '@/config/navigation';
import { useAuth } from '@/hooks/use-auth';

const change = 'armilore:menu';
function subscribe(listener: () => void) {
  window.addEventListener(change, listener);
  window.addEventListener('storage', listener);
  return () => {
    window.removeEventListener(change, listener);
    window.removeEventListener('storage', listener);
  };
}

// Presentation preference only. The router and authorization still use the full role policy.
export function useSidebarItems() {
  const { session, isAdmin } = useAuth();
  const key = 'armilore_sidebar_' + session?.user.id;
  const saved = useSyncExternalStore(subscribe, () => localStorage.getItem(key) ?? '');
  const hidden = new Set(saved.split(',').filter(Boolean));
  const groups = getVisibleNavGroups(isAdmin, true);
  const options = groups
    .flatMap((g) => g.items)
    .filter((item) => item.path !== '/settings' && item.path !== '/');
  return {
    options,
    hidden,
    groups: groups.map((g) => ({
      ...g,
      items: g.items.filter(
        (item) => item.path === '/' || item.path === '/settings' || !hidden.has(item.path),
      ),
    })),
    setVisible(path: string, show: boolean) {
      const next = options.filter((item) => (item.path === path ? !show : hidden.has(item.path)));
      localStorage.setItem(key, next.map((item) => item.path).join(','));
      window.dispatchEvent(new Event(change));
    },
  };
}
