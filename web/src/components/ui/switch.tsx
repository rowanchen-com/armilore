import * as React from 'react';
import { Switch as SwitchPrimitive } from 'radix-ui';

import { cn } from '@/lib/utils';
import { useFormTrigger } from './use-form-trigger';

function Switch({
  className,
  size = 'default',
  ref,
  name,
  form,
  checked,
  defaultChecked,
  disabled,
  required,
  value,
  onCheckedChange,
  ...props
}: React.ComponentProps<typeof SwitchPrimitive.Root> & {
  size?: 'sm' | 'default';
}) {
  const { triggerRef, inputId, associated } = useFormTrigger(ref, form);
  return (
    <SwitchPrimitive.unstable_Provider
      {...{ name, form, checked, defaultChecked, disabled, required, value, onCheckedChange }}
    >
      <SwitchPrimitive.unstable_Trigger
        ref={triggerRef}
        data-slot="switch"
        data-size={size}
        className={cn(
          'peer group/switch inline-flex shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent transition-all outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 data-[size=default]:h-[22px] data-[size=default]:w-10 data-[size=sm]:h-4 data-[size=sm]:w-7 data-[state=checked]:bg-primary data-[state=unchecked]:bg-border-strong',
          className,
        )}
        {...props}
      >
        <SwitchPrimitive.Thumb
          data-slot="switch-thumb"
          className="pointer-events-none block rounded-full bg-white shadow-sm ring-0 transition-transform group-data-[size=default]/switch:size-[18px] group-data-[size=sm]/switch:size-3 data-[state=checked]:translate-x-[calc(100%)] data-[state=checked]:bg-primary-foreground data-[state=unchecked]:translate-x-0"
        />
      </SwitchPrimitive.unstable_Trigger>
      {associated && <SwitchPrimitive.unstable_BubbleInput id={inputId} />}
    </SwitchPrimitive.unstable_Provider>
  );
}

export { Switch };
