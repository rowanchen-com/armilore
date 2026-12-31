import type { ReactNode } from 'react';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';

export function AppDialog({
  title,
  actions,
  busy = false,
  wide = false,
  onClose,
  children,
}: {
  title: ReactNode;
  actions?: ReactNode;
  busy?: boolean;
  wide?: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent
        aria-describedby={undefined}
        showCloseButton={!busy}
        scrollable={false}
        className={cn(
          'flex max-h-[90dvh] max-w-2xl flex-col rounded-xl p-0 text-sm',
          wide && 'h-[min(86dvh,60rem)] max-w-[min(92vw,75rem)]',
        )}
      >
        <header className="flex shrink-0 flex-wrap items-center gap-3 border-b border-border/80 px-5 py-4 pr-14">
          <DialogTitle className="text-base font-semibold">{title}</DialogTitle>
          {actions}
        </header>
        {children}
      </DialogContent>
    </Dialog>
  );
}
