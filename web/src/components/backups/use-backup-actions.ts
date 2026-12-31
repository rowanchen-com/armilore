import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { errorMessage } from '@/lib/api';

// Different snapshots can finish in any order. Only serialize operations on the same file.
export function useBackupActions<T extends string | number>() {
  const active = useRef(new Set<T>());
  const [pending, setPending] = useState<ReadonlySet<T>>(() => new Set());

  function mark(key: T, busy: boolean) {
    if (busy) active.current.add(key);
    else active.current.delete(key);
    setPending(new Set(active.current));
  }

  async function run(key: T, action: () => Promise<void>) {
    if (active.current.has(key)) return;
    mark(key, true);
    try {
      await action();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      mark(key, false);
    }
  }

  return { pending, mark, run };
}
