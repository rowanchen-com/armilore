import { useContext } from 'react';

import { ConfirmContext } from '@/contexts/confirm-context';

/** Returns `confirm(options)`, which resolves `true` only when the user confirms. */
export function useConfirm() {
  const context = useContext(ConfirmContext);
  if (!context) throw new Error('useConfirm must be used inside ConfirmProvider');
  return context;
}
