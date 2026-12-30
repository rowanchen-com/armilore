import { createContext, useContext } from 'react';

export interface ConfirmOptions {
  title: string;
  description?: string;
  /** Label of the confirm button. Defaults to "Confirm". */
  confirmText?: string;
  /** Styles the confirm button as destructive. */
  destructive?: boolean;
  /** Keeps the confirm button disabled until the user types exactly this text. */
  typeToConfirm?: string;
}

/** Opens the confirm dialog. Resolves `true` when the user confirms and `false` otherwise. */
export type ConfirmFn = (options: ConfirmOptions) => Promise<boolean>;

export const ConfirmContext = createContext<ConfirmFn | null>(null);

/** Returns `confirm(options)`, which resolves `true` only when the user confirms. */
export function useConfirm() {
  const context = useContext(ConfirmContext);
  if (!context) throw new Error('useConfirm must be used inside ConfirmProvider');
  return context;
}
