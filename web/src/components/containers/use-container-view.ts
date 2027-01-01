import { useState } from 'react';
import { refreshIntervals, useRefreshSeconds } from '@/hooks/use-refresh-preferences';
import type { MessageKey } from '@/lib/i18n';
import { columns } from './docker-resource-cells';

export const intervals = [...refreshIntervals, 60];
const columnKey = 'armilore_container_hidden';
export const optional = columns.containers.filter(
  ({ key }) => key !== 'common.name' && key !== 'common.status',
);

export function useContainerView() {
  const [seconds, interval] = useRefreshSeconds('containers', 15, intervals);
  const [hidden, setHidden] = useState(() => {
    const saved = (localStorage.getItem(columnKey) ?? 'common.created').split(',');
    return new Set(optional.map((c) => c.key).filter((key) => saved.includes(key)));
  });
  function toggle(key: MessageKey) {
    const next = new Set(hidden);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setHidden(next);
    localStorage.setItem(columnKey, [...next].join(','));
  }
  return { seconds, hidden, interval, toggle };
}
