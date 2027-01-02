import {
  Children,
  Fragment,
  isValidElement,
  useState,
  type ComponentProps,
  type ReactNode,
} from 'react';
import { cn } from '@/lib/utils';
import {
  Select,
  SelectBubbleInput,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from './select';
import { useFormTrigger } from './use-form-trigger';

// Reserve an empty Radix value for a placeholder. Prefix every real value,
// including "", so even a user-supplied sentinel string round-trips.
const encode = (value: string) => ':' + value;
type OptionProps = Pick<
  ComponentProps<'option'>,
  'value' | 'children' | 'className' | 'disabled' | 'hidden' | 'label' | 'title'
>;
type GroupProps = Pick<ComponentProps<'optgroup'>, 'children' | 'label' | 'disabled' | 'className'>;
type SelectionTarget = { value: string; name: string };
type SelectProps = Omit<
  ComponentProps<typeof SelectTrigger>,
  'value' | 'onChange' | 'defaultValue'
> & {
  wrapperClassName?: string;
  name?: string;
  value?: string | number;
  defaultValue?: string | number;
  required?: boolean;
  autoComplete?: string;
  onChange?: (event: { target: SelectionTarget; currentTarget: SelectionTarget }) => void;
};

function optionValue({ value, children }: OptionProps) {
  return String(value ?? Children.toArray(children).join(''));
}

export function NativeSelectOption(props: OptionProps) {
  const { children, label, disabled, className, title } = props;
  return (
    <SelectItem
      value={encode(optionValue(props))}
      disabled={disabled}
      className={className}
      title={title}
    >
      {label ?? children}
    </SelectItem>
  );
}

export function NativeSelectOptGroup({ label, className, children }: GroupProps) {
  return (
    <SelectGroup className={className}>
      <SelectLabel>{label}</SelectLabel>
      {children}
    </SelectGroup>
  );
}

function parseOptions(children: ReactNode) {
  const choices = new Map<string, ReactNode>();
  let first: string | undefined;
  let placeholder: ReactNode;
  function visit(nodes: ReactNode, groupDisabled = false): ReactNode {
    return Children.map(nodes, (child) => {
      if (!isValidElement<OptionProps>(child)) return null;
      const props = child.props;
      if (child.type === Fragment) return visit(props.children, groupDisabled);
      const disabled = groupDisabled || !!props.disabled;
      if (child.type === NativeSelectOptGroup || child.type === 'optgroup') {
        return (
          <NativeSelectOptGroup label={props.label} className={props.className}>
            {visit(props.children, disabled)}
          </NativeSelectOptGroup>
        );
      }
      const value = optionValue(props);
      if (props.hidden || (disabled && value === '')) {
        placeholder = props.label ?? props.children;
        return null;
      }
      if (!disabled) first ??= value;
      choices.set(value, props.label ?? props.children);
      return <NativeSelectOption {...props} disabled={disabled} />;
    });
  }
  const items = visit(children);
  return { items, choices, first, placeholder };
}

export function NativeSelect({
  wrapperClassName,
  value,
  defaultValue,
  name,
  onChange,
  children,
  required,
  disabled,
  form,
  autoComplete,
  ref,
  ...props
}: SelectProps) {
  const { triggerRef, inputId, associated } = useFormTrigger(ref, form);
  const { items, choices, first, placeholder } = parseOptions(children);
  const [uncontrolled, setUncontrolled] = useState(defaultValue);
  const raw = value ?? uncontrolled;
  const candidate = raw == null ? first : String(raw);
  const selected =
    candidate !== undefined && choices.has(candidate)
      ? candidate
      : placeholder != null
        ? undefined
        : first;
  const current = selected ?? '';
  return (
    <div
      data-slot="native-select-wrapper"
      className={cn('relative w-full min-w-0', wrapperClassName)}
    >
      <Select
        value={selected === undefined || (required && !current) ? '' : encode(current)}
        disabled={disabled}
        required={required}
        form={form}
        autoComplete={autoComplete}
        onValueChange={(next) => {
          if (!next.startsWith(':')) return;
          const decoded = next.slice(1);
          if (value === undefined) setUncontrolled(decoded);
          const target = { value: decoded, name: name ?? '' };
          onChange?.({ target, currentTarget: target });
        }}
      >
        <SelectTrigger {...props} ref={triggerRef} form={form}>
          <SelectValue placeholder={placeholder ?? choices.get('')}>
            {choices.get(current)}
          </SelectValue>
        </SelectTrigger>
        <SelectContent>{items}</SelectContent>
        {/* The encoded value must never be submitted. Only the decoded field has a name. */}
        {associated && <SelectBubbleInput id={inputId} />}
      </Select>
      {name && <input type="hidden" form={form} name={name} value={current} disabled={disabled} />}
    </div>
  );
}
