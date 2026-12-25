import { useRef, useState, type ComponentProps } from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import type { ConfirmOptions } from '@/contexts/confirm-context';
import { useConfirm } from '@/hooks/use-confirm';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/utils';

interface AsyncButtonProps extends Omit<ComponentProps<typeof Button>, 'onClick' | 'asChild'> {
  /** Runs on click. The button is disabled and shows a spinner until the promise settles. */
  onClick: () => Promise<unknown>;
  /**
   * Asks with the confirm dialog first. `onClick` runs only after the user confirms, so the
   * spinner covers the request and not the time the dialog is open.
   */
  confirm?: ConfirmOptions;
}

/**
 * Button for an action that calls the API. While `onClick` runs, the leading icon becomes a
 * spinner, repeated clicks are ignored, and an error the handler did not catch becomes a toast.
 */
export function AsyncButton({
  onClick,
  confirm: confirmOptions,
  disabled,
  size,
  className,
  children,
  ...props
}: AsyncButtonProps) {
  const confirm = useConfirm();
  const [pending, setPending] = useState(false);
  const runningRef = useRef(false);
  const spinnerSize =
    size === 'sm' ? 'size-3.5' : size === 'xs' || size === 'icon-xs' ? 'size-3' : undefined;

  async function handleClick() {
    if (runningRef.current) return;
    runningRef.current = true;
    try {
      if (confirmOptions && !(await confirm(confirmOptions))) return;
      setPending(true);
      await onClick();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      runningRef.current = false;
      setPending(false);
    }
  }

  return (
    <Button
      // Inside a form, a click must run `onClick` only, never also submit the form.
      type="button"
      {...props}
      size={size}
      disabled={disabled || pending}
      aria-busy={pending || undefined}
      className={cn(pending && '[&>svg:not([data-slot=spinner])]:hidden', className)}
      onClick={() => void handleClick()}
    >
      {pending && <Spinner aria-hidden className={spinnerSize} />}
      {children}
    </Button>
  );
}
