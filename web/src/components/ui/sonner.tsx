import { CheckCircle, CircleNotch, Info, Warning, XCircle } from '@phosphor-icons/react';
import { Toaster as Sonner, type ToasterProps } from 'sonner';

import { useTheme } from '@/hooks/use-theme';

/** The `toaster` class maps sonner's palette to the panel tokens (see `styles/globals.css`). */
function Toaster({ ...props }: ToasterProps) {
  const { dark } = useTheme();

  return (
    <Sonner
      theme={dark ? 'dark' : 'light'}
      className="toaster group"
      offset={12}
      mobileOffset={12}
      gap={8}
      style={{ zIndex: 100 }}
      icons={{
        success: <CheckCircle className="size-4" />,
        info: <Info className="size-4" />,
        warning: <Warning className="size-4" />,
        error: <XCircle className="size-4" />,
        loading: <CircleNotch weight="bold" className="size-4 animate-spin" />,
      }}
      {...props}
    />
  );
}

export { Toaster };
