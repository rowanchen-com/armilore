import { CheckCircle, CircleNotch, Info, Warning, WarningCircle, X } from '@phosphor-icons/react';
import { Toaster as Sonner, type ToasterProps } from 'sonner';

import { useI18n } from '@/hooks/use-i18n';
import { useTheme } from '@/hooks/use-theme';

/** The `toaster` class maps sonner's palette to the panel tokens (see `styles/globals.css`). */
function Toaster({ icons, toastOptions, ...props }: ToasterProps) {
  const { t } = useI18n();
  const { dark } = useTheme();

  return (
    <Sonner
      theme={dark ? 'dark' : 'light'}
      className="toaster group"
      closeButton
      toastOptions={{ closeButtonAriaLabel: t('common.close'), ...toastOptions }}
      offset={16}
      mobileOffset={12}
      gap={8}
      style={{ zIndex: 100 }}
      icons={{
        success: <CheckCircle weight="fill" className="size-[18px] text-success" />,
        info: <Info weight="fill" className="size-[18px] text-[var(--link)]" />,
        warning: <Warning weight="fill" className="size-[18px] text-warning" />,
        error: <WarningCircle weight="fill" className="size-[18px] text-destructive" />,
        loading: (
          <CircleNotch weight="bold" className="size-[18px] animate-spin text-muted-foreground" />
        ),
        close: <X weight="bold" className="size-3.5" />,
        ...icons,
      }}
      {...props}
    />
  );
}

export { Toaster };
