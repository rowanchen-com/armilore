import { useState } from 'react';
import type { MessageKey } from '@/lib/i18n';
import { columns } from './docker-resource-cells';

export const intervals = [0, 5, 15, 30, 60];
const intervalKey = 'armilore_container_interval';
const columnKey = 'armilore_container_hidden';
export const optional = columns.containers.filter(
  ({ key }) => key !== 'common.name' && key !== 'common.status',
);

export function useContainerView() {
  const [seconds, setSeconds] = useState(() => {
    const saved = Number(localStorage.getItem(intervalKey) ?? 15);
    return intervals.includes(saved) ? saved : 15;
  });
  const [hidden, setHidden] = useState(() => {
    const saved = (localStorage.getItem(columnKey) ?? 'common.created').split(',');
    return new Set(optional.map((c) => c.key).filter((key) => saved.includes(key)));
  });
  function interval(value: number) {
    setSeconds(value);
    localStorage.setItem(intervalKey, String(value));
  }
  function toggle(key: MessageKey) {
    const next = new Set(hidden);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setHidden(next);
    localStorage.setItem(columnKey, [...next].join(','));
  }
  return { seconds, hidden, interval, toggle };
}
