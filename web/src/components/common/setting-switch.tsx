import { useId, type ComponentProps, type ReactNode } from 'react';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';

type Props = Omit<ComponentProps<typeof Switch>, 'title'> & {
  label: ReactNode;
  description?: ReactNode;
};

export function SettingSwitch({ label, description, ...props }: Props) {
  const id = useId();
  return (
    <div className="flex min-w-0 items-center justify-between gap-5 py-3.5 first:pt-0 last:pb-0">
      <div className="min-w-0 space-y-1 wrap-anywhere">
        <Label htmlFor={id} className="cursor-pointer text-sm leading-relaxed">
          {label}
        </Label>
        {description && (
          <p id={id + '-description'} className="text-sm leading-relaxed text-muted-foreground">
            {description}
          </p>
        )}
      </div>
      <Switch id={id} aria-describedby={description ? id + '-description' : undefined} {...props} />
    </div>
  );
}
