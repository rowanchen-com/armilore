import { useId, type ComponentProps } from 'react';

// Keep native styling and form submission semantics for checkboxes, files and ranges.
export function NativeInput({ id, ...props }: ComponentProps<'input'>) {
  const fallbackId = useId();
  return <input id={id ?? fallbackId} {...props} />;
}
