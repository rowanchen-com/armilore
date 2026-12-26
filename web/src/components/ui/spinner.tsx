import type * as React from 'react';
import { CircleNotch } from '@phosphor-icons/react';

import { useI18n } from '@/hooks/use-i18n';
import { cn } from '@/lib/utils';

function Spinner({ className, ...props }: React.ComponentProps<'svg'>) {
  const { t } = useI18n();

  return (
    <CircleNotch
      weight="bold"
      data-slot="spinner"
      role="status"
      aria-label={t('common.loading')}
      className={cn('size-4 animate-spin', className)}
      {...props}
    />
  );
}

export { Spinner };
