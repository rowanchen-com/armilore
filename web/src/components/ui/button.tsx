import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { Slot } from 'radix-ui';

import { cn } from '@/lib/utils';

const buttonVariants = cva(
  "inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-[7px] font-medium whitespace-nowrap transition-colors duration-150 outline-none select-none focus-visible:border-ring focus-visible:ring-[2px] focus-visible:ring-ring/40 disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default:
          'bg-primary text-primary-foreground shadow-[0_1px_1px_rgba(16,18,24,0.08)] hover:bg-primary/90 dark:shadow-none',
        destructive:
          'bg-destructive text-white shadow-[0_1px_1px_rgba(16,18,24,0.08)] hover:bg-destructive/90 dark:bg-[#d63649] dark:text-white dark:shadow-none dark:hover:bg-[#e24557]',
        outline:
          'border border-border bg-card text-foreground shadow-[0_1px_1px_rgba(16,18,24,0.03)] hover:border-border-strong hover:bg-accent/60 dark:shadow-none',
        filter: [
          'max-w-full border border-border-strong bg-card text-subtle-foreground whitespace-normal wrap-anywhere',
          'aria-[pressed=false]:hover:border-muted-foreground aria-[pressed=false]:hover:bg-accent aria-[pressed=false]:hover:text-foreground',
          'aria-pressed:border-primary aria-pressed:bg-primary/10 aria-pressed:text-primary',
          'focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-card',
        ],
        secondary:
          'bg-secondary text-secondary-foreground hover:bg-accent hover:text-accent-foreground',
        ghost: 'text-subtle-foreground hover:bg-accent/70 hover:text-foreground',
        link: 'text-primary underline-offset-4 hover:underline',
      },
      size: {
        default: 'h-control px-3.5 text-sm',
        xs: "h-7 gap-1.5 px-2.5 text-xs [&_svg:not([class*='size-'])]:size-3.5",
        sm: 'h-8 px-3 text-sm',
        lg: 'h-[40px] px-5 text-sm',
        icon: "size-control [&_svg:not([class*='size-'])]:size-4",
        'icon-xs': "size-7 [&_svg:not([class*='size-'])]:size-4",
        'icon-sm': "size-8 [&_svg:not([class*='size-'])]:size-4",
        'icon-lg': "size-[40px] [&_svg:not([class*='size-'])]:size-4",
      },
    },
    compoundVariants: [
      { variant: 'filter', size: 'sm', class: 'h-auto min-h-8' },
      { variant: 'filter', size: 'xs', class: 'h-auto min-h-7' },
    ],
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
);

function Button({
  className,
  variant = 'default',
  size = 'default',
  asChild = false,
  ...props
}: React.ComponentProps<'button'> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean;
  }) {
  const Comp = asChild ? Slot.Root : 'button';

  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  );
}

export { Button };
