import { useId, useState, type ComponentProps } from 'react';
import { Eye, EyeSlash } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useI18n } from '@/hooks/use-i18n';
import { cn } from '@/lib/utils';

// For forms that edit a credential without an editable account field.
export function CredentialUsername({ id, value }: { id?: string; value: string }) {
  const fallbackId = useId();
  return (
    <input
      type="text"
      id={id ?? fallbackId}
      name="username"
      autoComplete="username"
      value={value}
      readOnly
      tabIndex={-1}
      aria-hidden="true"
      className="sr-only"
    />
  );
}

export function PasswordInput({
  className,
  disabled,
  ...props
}: Omit<ComponentProps<'input'>, 'type'>) {
  const { t } = useI18n();
  const [visible, setVisible] = useState(false);
  return (
    <div className="relative min-w-0">
      <Input
        {...props}
        className={cn('pr-10', className)}
        disabled={disabled}
        type={visible ? 'text' : 'password'}
      />
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        className="absolute top-1/2 right-1 -translate-y-1/2"
        disabled={disabled}
        aria-label={t('common.showPassword')}
        aria-pressed={visible}
        onClick={() => setVisible(!visible)}
      >
        {visible ? <EyeSlash /> : <Eye />}
      </Button>
    </div>
  );
}
