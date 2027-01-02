import { useCallback, useId, useImperativeHandle, useRef, useState, type Ref } from 'react';

// Radix's convenience roots don't expose an id for the native form control.
// Match their form detection while keeping the trigger's ref and id independent.
export function useFormTrigger(ref?: Ref<HTMLButtonElement>, form?: string) {
  const inputId = useId();
  const control = useRef<HTMLButtonElement>(null);
  const [inForm, setInForm] = useState(false);
  const triggerRef = useCallback((node: HTMLButtonElement | null) => {
    control.current = node;
    if (node) setInForm(!!node.closest('form'));
  }, []);
  useImperativeHandle(ref, () => control.current!, []);
  return { triggerRef, inputId, associated: !!form || inForm };
}
