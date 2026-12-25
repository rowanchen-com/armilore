import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';

import { ConfirmDialog } from '@/components/confirm-dialog';
import { ConfirmContext, type ConfirmFn, type ConfirmOptions } from '@/contexts/confirm-context';

interface ConfirmRequest {
  id: number;
  options: ConfirmOptions;
}

/** Owns the one app-wide confirm dialog behind `useConfirm()`. */
export function ConfirmProvider({ children }: { children: ReactNode }) {
  // The last request stays in state after closing so the dialog keeps its text while it fades out.
  const [request, setRequest] = useState<ConfirmRequest | null>(null);
  const [open, setOpen] = useState(false);
  const resolveRef = useRef<((confirmed: boolean) => void) | null>(null);
  const nextIdRef = useRef(0);

  const settle = useCallback((confirmed: boolean) => {
    const resolve = resolveRef.current;
    resolveRef.current = null;
    setOpen(false);
    resolve?.(confirmed);
  }, []);

  const confirm = useCallback<ConfirmFn>(
    (options) =>
      new Promise<boolean>((resolve) => {
        // A newer request replaces one that is still open; the earlier caller gets `false`.
        resolveRef.current?.(false);
        resolveRef.current = resolve;
        nextIdRef.current += 1;
        setRequest({ id: nextIdRef.current, options });
        setOpen(true);
      }),
    [],
  );

  // Never leave a caller waiting if the provider unmounts.
  useEffect(
    () => () => {
      resolveRef.current?.(false);
      resolveRef.current = null;
    },
    [],
  );

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      {request && (
        <ConfirmDialog
          key={request.id}
          open={open}
          options={request.options}
          onConfirm={() => settle(true)}
          onCancel={() => settle(false)}
        />
      )}
    </ConfirmContext.Provider>
  );
}
