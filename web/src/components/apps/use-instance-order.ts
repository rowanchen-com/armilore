import { useState } from 'react';
import { toast } from 'sonner';
import { useAuth } from '@/hooks/use-auth';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import { type InstalledAppInstance } from '@/lib/apps/types';

export function useInstanceOrder(installed: InstalledAppInstance[], loadAll: () => Promise<void>) {
  const { t } = useI18n();
  const { isAdmin } = useAuth();
  const [sortMode, setSortMode] = useState(false);
  const [sortDraft, setSortDraft] = useState<InstalledAppInstance[]>([]);
  const [dragInstallId, setDragInstallId] = useState<number | null>(null);
  const [savingOrder, setSavingOrder] = useState(false);
  const canSort = isAdmin && installed.length > 1;

  function enterSortMode() {
    if (!canSort) return;
    setSortDraft([...installed]);
    setSortMode(true);
  }

  function cancelSortMode() {
    setSortMode(false);
    setSortDraft([]);
    setDragInstallId(null);
  }

  async function confirmSortOrder() {
    if (!canSort || savingOrder) return;
    setSavingOrder(true);
    try {
      await api.put('/apps/installed/order', {
        items: sortDraft.map((item, idx) => ({
          install_id: item.install_id,
          position: idx + 1,
        })),
      });
      await loadAll();
      toast.success(t('common.changesSaved'));
      setSortMode(false);
      setSortDraft([]);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSavingOrder(false);
    }
  }

  function moveSortItem(index: number, delta: number) {
    const target = index + delta;
    if (target < 0 || target >= sortDraft.length) return;
    const copy = [...sortDraft];
    const [moved] = copy.splice(index, 1);
    copy.splice(target, 0, moved);
    setSortDraft(copy);
  }

  function dropSortItem(targetInstallId: number) {
    if (dragInstallId == null || dragInstallId === targetInstallId) return;
    const from = sortDraft.findIndex((i) => i.install_id === dragInstallId);
    const to = sortDraft.findIndex((i) => i.install_id === targetInstallId);
    if (from < 0 || to < 0) return;
    const copy = [...sortDraft];
    const [moved] = copy.splice(from, 1);
    copy.splice(to, 0, moved);
    setDragInstallId(null);
    setSortDraft(copy);
  }

  return {
    canSort,
    sortMode,
    sortDraft,
    setDragInstallId,
    savingOrder,
    enterSortMode,
    cancelSortMode,
    confirmSortOrder,
    moveSortItem,
    dropSortItem,
  };
}
