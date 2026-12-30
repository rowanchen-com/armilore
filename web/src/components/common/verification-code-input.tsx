import type { ComponentProps } from 'react';

import { Input } from '@/components/ui/input';

type Props = Omit<ComponentProps<typeof Input>, 'value' | 'onChange' | 'onPaste' | 'type'> & {
  value: string;
  onValueChange: (value: string) => void;
};

function digits(text: string) {
  return text
    .replace(/[０-９]/g, (digit) => String.fromCharCode(digit.charCodeAt(0) - 0xfee0))
    .replace(/[\s-]/g, '');
}

export function VerificationCodeInput({ onValueChange, ...props }: Props) {
  return (
    <Input
      type="text"
      inputMode="numeric"
      autoComplete="one-time-code"
      spellCheck={false}
      {...props}
      onPaste={(event) => {
        const value = digits(event.clipboardData.getData('text'));
        if (!/^\d{6}$/.test(value)) return;
        event.preventDefault();
        onValueChange(value);
      }}
      onChange={(event) => {
        const value = digits(event.currentTarget.value);
        if (/^\d{0,6}$/.test(value)) onValueChange(value);
      }}
    />
  );
}
