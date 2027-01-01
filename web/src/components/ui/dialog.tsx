import * as React from 'react';
import { X } from '@phosphor-icons/react';
import { Dialog as DialogPrimitive } from 'radix-ui';

import { DrawerActions } from '@/hooks/use-drawer-action';
import { useI18n } from '@/hooks/use-i18n';
import { useRetainedValue } from '@/hooks/use-retained-value';
import { cn } from '@/lib/utils';

const DialogExiting = React.createContext(false);

// Place this outside a conditional dialog, so the form and its local state
// survive the parent's decision to close (including an async discard prompt).
function DialogPresence({ children }: { children: React.ReactNode }) {
  const parentExiting = React.useContext(DialogExiting);
  const { value, open, key } = useRetainedValue(React.isValidElement(children) ? children : null);
  if (!value) return null;
  return (
    <DialogExiting key={key} value={parentExiting || !open}>
      {value}
    </DialogExiting>
  );
}

function Dialog({ open, ...props }: React.ComponentProps<typeof DialogPrimitive.Root>) {
  // Trigger-based dialogs already stay mounted under Radix's own presence.
  if (open === undefined) return <DialogPrimitive.Root data-slot="dialog" {...props} />;
  return (
    <DialogPresence>
      {open && <ControlledDialog {...props} />}
    </DialogPresence>
  );
}

function ControlledDialog({
  onOpenChange,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Root>) {
  const exiting = React.useContext(DialogExiting);
  return (
    <DialogPrimitive.Root
      data-slot="dialog"
      {...props}
      open={!exiting}
      onOpenChange={exiting ? undefined : onOpenChange}
    />
  );
}

function DialogPortal({ ...props }: React.ComponentProps<typeof DialogPrimitive.Portal>) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />;
}

function DialogOverlay({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Overlay>) {
  return (
    <DialogPrimitive.Overlay
      data-slot="dialog-overlay"
      className={cn(
        'fixed inset-0 z-50 bg-black/35 backdrop-blur-[1.5px] dark:bg-black/55 motion-safe:duration-200 motion-safe:data-[state=closed]:animate-out data-[state=closed]:fade-out-0 motion-safe:data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:pointer-events-none!',
        className,
      )}
      {...props}
    />
  );
}

// Keep the first button (or a visually hidden file input) out of the default focus path.
function focusDialogOnOpen(event: Event) {
  const content = event.currentTarget;
  if (!(content instanceof HTMLElement)) return;
  event.preventDefault();
  const fields = content.querySelectorAll<HTMLElement>('[autofocus], [data-autofocus]');
  for (const field of fields) {
    if (
      !field.matches('input, textarea, select, [contenteditable="true"]') ||
      field.matches(':disabled, [type="hidden"]') ||
      field.closest('.sr-only, [hidden], [inert], [aria-hidden="true"]') ||
      !field.getClientRects().length ||
      getComputedStyle(field).visibility !== 'visible'
    ) {
      continue;
    }
    field.focus({ preventScroll: true });
    if (field === document.activeElement) return;
  }
  content.focus({ preventScroll: true });
}

function DialogContent({
  className,
  children,
  showCloseButton = true,
  scrollable = true,
  drawer = false,
  allowOutsideInteraction = true,
  onOpenAutoFocus = focusDialogOnOpen,
  onPointerDownOutside,
  onInteractOutside,
  onFocusOutside,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {
  showCloseButton?: boolean;
  scrollable?: boolean;
  drawer?: boolean;
  /** Set to false to keep outside interactions from dismissing the dialog. */
  allowOutsideInteraction?: boolean;
}) {
  const { t } = useI18n();
  const exiting = React.useContext(DialogExiting);
  const pendingActions = React.useRef(0);

  function guardOutsideInteraction(event: Event) {
    if (
      !allowOutsideInteraction ||
      pendingActions.current > 0 ||
      (event.target instanceof Element && event.target.closest('[data-sonner-toaster]'))
    ) {
      event.preventDefault();
    }
  }

  return (
    <DialogPortal>
      <DialogOverlay />
      <DialogPrimitive.Content
        data-slot="dialog-content"
        data-drawer={drawer || undefined}
        inert={exiting || undefined}
        tabIndex={-1}
        onOpenAutoFocus={onOpenAutoFocus}
        className={cn(
          'fixed z-50 bg-popover text-popover-foreground shadow-xl outline-none motion-safe:duration-200 motion-safe:data-[state=closed]:animate-out motion-safe:data-[state=open]:animate-in data-[state=closed]:pointer-events-none!',
          drawer
            ? 'group/drawer inset-y-0 right-0 flex h-dvh w-full max-w-[46rem] flex-col overflow-hidden border-l data-[state=closed]:slide-out-to-right data-[state=open]:slide-in-from-right'
            : 'top-1/2 left-1/2 max-h-[calc(100dvh-2rem)] w-[calc(100vw-28px)] max-w-[540px] -translate-x-1/2 -translate-y-1/2 rounded-[12px] border p-5 data-[state=closed]:fade-out-0 data-[state=closed]:slide-out-to-bottom-2 data-[state=open]:fade-in-0 data-[state=open]:slide-in-from-bottom-2',
          !drawer && (scrollable ? 'overflow-y-auto overscroll-contain' : 'overflow-clip'),
          className,
        )}
        onPointerDownOutside={(event) => {
          guardOutsideInteraction(event);
          onPointerDownOutside?.(event);
        }}
        onInteractOutside={(event) => {
          guardOutsideInteraction(event);
          onInteractOutside?.(event);
        }}
        onFocusOutside={(event) => {
          if (drawer || !allowOutsideInteraction) event.preventDefault();
          onFocusOutside?.(event);
        }}
        {...props}
      >
        <DrawerActions value={drawer ? pendingActions : null}>{children}</DrawerActions>
        {showCloseButton && (
          <DialogPrimitive.Close
            data-slot="dialog-close"
            className="absolute top-3.5 right-3.5 inline-flex size-8 group-data-[drawer]/drawer:top-4 group-data-[drawer]/drawer:right-4 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors outline-none hover:bg-accent hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none"
          >
            <X weight="bold" className="size-4" />
            <span className="sr-only">{t('common.close')}</span>
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Content>
    </DialogPortal>
  );
}

function DialogHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="dialog-header"
      className={cn(
        'mb-4 flex flex-col gap-1 pr-6 group-data-[drawer]/drawer:mb-0 group-data-[drawer]/drawer:min-h-16 group-data-[drawer]/drawer:shrink-0 group-data-[drawer]/drawer:justify-center group-data-[drawer]/drawer:border-b group-data-[drawer]/drawer:py-4 group-data-[drawer]/drawer:pr-14 group-data-[drawer]/drawer:pl-5 sm:group-data-[drawer]/drawer:pl-6',
        className,
      )}
      {...props}
    />
  );
}

function DialogBody({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="dialog-body"
      className={cn(
        'min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain [scrollbar-gutter:stable] px-5 py-5 sm:px-6',
        className,
      )}
      {...props}
    />
  );
}

function DialogFooter({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        'mt-5 flex flex-wrap items-center justify-end gap-2 group-data-[drawer]/drawer:mt-0 group-data-[drawer]/drawer:shrink-0 group-data-[drawer]/drawer:border-t group-data-[drawer]/drawer:bg-muted/20 group-data-[drawer]/drawer:px-5 group-data-[drawer]/drawer:py-3.5 sm:group-data-[drawer]/drawer:px-6',
        className,
      )}
      {...props}
    />
  );
}

function DialogTitle({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn('text-title font-semibold', className)}
      {...props}
    />
  );
}

function DialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn('text-sm text-subtle-foreground', className)}
      {...props}
    />
  );
}

export {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPresence,
  DialogTitle,
};
