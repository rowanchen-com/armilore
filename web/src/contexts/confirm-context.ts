import { createContext } from 'react';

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
