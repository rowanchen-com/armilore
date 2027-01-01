import { useId, useRef, useState, type SubmitEvent } from 'react';
import { WarningCircle } from '@phosphor-icons/react';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import type { ConfirmOptions } from '@/hooks/use-confirm';
import { useI18n } from '@/hooks/use-i18n';

interface ConfirmDialogProps {
  open: boolean;
  options: ConfirmOptions;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * The dialog behind `useConfirm()`. ConfirmProvider mounts a fresh one per request, so the typed
 * confirmation text never carries over. Cancel, Escape and closing all count as "no".
 */
export function ConfirmDialog({ open, options, onConfirm, onCancel }: ConfirmDialogProps) {
  const { t } = useI18n();
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [typed, setTyped] = useState('');
  const { title, description, confirmText, destructive = false, typeToConfirm } = options;
  const confirmed = !typeToConfirm || typed === typeToConfirm;
  // The prompt keeps each locale's word order around the highlighted text.
  const [promptBefore, promptAfter = ''] = t('common.typeToConfirm').split('{text}');

  function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    // Enter in the confirmation field; the dialog buttons are not submit buttons.
    event.preventDefault();
    if (confirmed) onConfirm();
  }

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onCancel();
      }}
    >
      <AlertDialogContent
        // Without a description, drop the reference Radix would otherwise point at nothing.
        {...(description ? {} : { 'aria-describedby': undefined })}
        onOpenAutoFocus={(event) => {
          // Without a confirmation field the dialog focuses Cancel, the safe default.
          if (!typeToConfirm) return;
          event.preventDefault();
          inputRef.current?.focus();
        }}
      >
        <form onSubmit={handleSubmit}>
          <AlertDialogHeader className="flex-row items-start gap-3">
            {destructive && (
              <span
                aria-hidden="true"
                className="inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-destructive/10 text-destructive"
              >
                <WarningCircle weight="fill" className="size-5" />
              </span>
            )}
            <div className="min-w-0 flex-1 space-y-1 self-center wrap-anywhere">
              <AlertDialogTitle>{title}</AlertDialogTitle>
              {description && (
                <AlertDialogDescription className="max-h-[35dvh] overflow-auto whitespace-pre-wrap">
                  {description}
                </AlertDialogDescription>
              )}
            </div>
          </AlertDialogHeader>
          {typeToConfirm && (
            <div className="space-y-1.5">
              <Label
                htmlFor={inputId}
                className="block font-normal break-all text-subtle-foreground select-text"
              >
                {promptBefore}
                <code className="rounded-sm bg-muted px-1 py-0.5 font-mono font-semibold text-foreground">
                  {typeToConfirm}
                </code>
                {promptAfter}
              </Label>
              <Input
                ref={inputRef}
                id={inputId}
                value={typed}
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                className="font-mono"
                onChange={(event) => setTyped(event.target.value)}
              />
            </div>
          )}
          <AlertDialogFooter className="flex-wrap">
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              variant={destructive ? 'destructive' : 'default'}
              disabled={!confirmed}
              onClick={onConfirm}
            >
              {confirmText ?? t('common.confirm')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  );
}
