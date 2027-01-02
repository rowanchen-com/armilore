import { useState } from 'react';
import { useRequestReview } from '@/hooks/use-request-review';
import { useAuth } from '@/hooks/use-auth';
import { api } from '@/lib/api';

export type GroupData = { names: string[]; assignments: Record<string, string> };
type Groups = { revision: string; groups: GroupData };
export function useComposeGroups(enabled: boolean, node: number) {
  const { isAdmin } = useAuth();
  const path = '/containers/compose-groups?node=' + node;
  const { review, error, refresh } = useRequestReview<Groups>(path, enabled && isAdmin);
  const [selected, select] = useState('');
  const current = selected === '*' || review?.groups.names.includes(selected) ? selected : '';
  async function save(groups: GroupData) {
    if (!review) return;
    await api.put(path, { revision: review.revision, groups }, true);
    select('');
    refresh();
  }
  return { review, error, refresh, save, current, select, isAdmin };
}
