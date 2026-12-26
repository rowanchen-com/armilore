import * as React from 'react';
import { ArrowLeft, X } from '@phosphor-icons/react';
import { Dialog as DialogPrimitive } from 'radix-ui';

import { cn } from '@/lib/utils';

function Sheet({ ...props }: React.ComponentProps<typeof DialogPrimitive.Root>) {
  return <DialogPrimitive.Root data-slot="sheet" {...props} />;
}

function SheetPortal({ ...props }: React.ComponentProps<typeof DialogPrimitive.Portal>) {
  return <DialogPrimitive.Portal data-slot="sheet-portal" {...props} />;
}

function SheetOverlay({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Overlay>) {
  return (
    <DialogPrimitive.Overlay
      data-slot="sheet-overlay"
      className={cn(
        'fixed inset-0 z-50 bg-black/45 backdrop-blur-[2px] data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0',
        className,
      )}
      {...props}
    />
  );
}

function SheetContent({
  className,
  children,
  size = 'default',
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {
  size?: 'default' | 'lg' | 'xl';
}) {
  const widthClass =
    size === 'xl'
      ? 'sm:max-w-[760px]'
      : size === 'lg'
        ? 'sm:max-w-[660px]'
        : 'sm:max-w-[580px]';

  return (
    <SheetPortal>
      <SheetOverlay />
      <DialogPrimitive.Content
        data-slot="sheet-content"
        className={cn(
          'fixed inset-y-0 right-0 z-50 flex h-full w-full flex-col overflow-x-hidden border-l border-border bg-popover text-popover-foreground shadow-2xl duration-200 outline-none data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:slide-out-to-right data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:slide-in-from-right',
          widthClass,
          className,
        )}
        {...props}
      >
        {children}
      </DialogPrimitive.Content>
    </SheetPortal>
  );
}

function SheetHeader({
  title,
  backLabel,
  onBack,
  titleAction,
  extra,
  disabled,
  className,
}: {
  title: React.ReactNode;
  backLabel: string;
  onBack: () => void;
  titleAction?: React.ReactNode;
  extra?: React.ReactNode;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <div
      data-slot="sheet-header"
      className={cn(
        'flex shrink-0 items-center justify-between gap-3 border-b border-border bg-popover px-5 py-3.5',
        className,
      )}
    >
      <div className="flex min-w-0 items-center gap-3">
        <button
          type="button"
          disabled={disabled}
          onClick={onBack}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-1 text-sm text-subtle-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
        >
          <ArrowLeft weight="regular" className="size-4" />
          <span>{backLabel}</span>
        </button>
        <span className="h-4 w-px bg-border" aria-hidden="true" />
        <DialogPrimitive.Title className="truncate text-base font-semibold text-foreground">
          {title}
        </DialogPrimitive.Title>
        {titleAction && (
          <>
            <span className="h-4 w-px bg-border" aria-hidden="true" />
            <div className="shrink-0">{titleAction}</div>
          </>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {extra}
        <DialogPrimitive.Close
          disabled={disabled}
          className="inline-flex size-8 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors outline-none hover:bg-muted hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50"
        >
          <X weight="bold" className="size-4" />
          <span className="sr-only">Close</span>
        </DialogPrimitive.Close>
      </div>
    </div>
  );
}

function SheetDescription({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      data-slot="sheet-description"
      className={cn('text-xs text-muted-foreground', className)}
      {...props}
    />
  );
}

function SheetBody({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="sheet-body"
      className={cn('min-h-0 w-full min-w-0 flex-1 overflow-x-hidden overflow-y-auto px-6 py-5', className)}
      {...props}
    />
  );
}

function SheetFooter({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="sheet-footer"
      className={cn(
        'flex shrink-0 items-center justify-end gap-2.5 border-t border-border bg-popover px-6 py-3.5',
        className,
      )}
      {...props}
    />
  );
}

export { Sheet, SheetBody, SheetContent, SheetDescription, SheetFooter, SheetHeader };
