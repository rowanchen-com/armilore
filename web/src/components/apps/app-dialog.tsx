import type { ReactNode } from 'react';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';

export function AppDialog({
  title,
  actions,
  busy = false,
  drawer = false,
  onClose,
  children,
}: {
  title: ReactNode;
  actions?: ReactNode;
  busy?: boolean;
  drawer?: boolean;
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
        drawer={drawer}
        aria-describedby={undefined}
        showCloseButton={!busy}
        allowOutsideInteraction={!busy}
        scrollable={false}
        className={cn(
          'flex flex-col p-0 text-sm',
          drawer ? 'max-w-5xl' : 'max-h-[90dvh] max-w-2xl rounded-xl',
        )}
      >
        <header className="flex shrink-0 flex-wrap items-center gap-3 border-b border-border/80 px-5 py-4 pr-14">
          <DialogTitle className="min-w-0 text-base font-semibold wrap-anywhere">
            {title}
          </DialogTitle>
          {actions}
        </header>
        {children}
      </DialogContent>
    </Dialog>
  );
}
