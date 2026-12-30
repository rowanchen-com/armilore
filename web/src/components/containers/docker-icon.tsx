import { forwardRef } from 'react';
import type { Icon, IconProps } from '@phosphor-icons/react';

export const DockerIcon: Icon = forwardRef<SVGSVGElement, IconProps>(function DockerIcon(
  { size = '1em', color = 'currentColor', weight: _weight, mirrored, ...props },
  ref,
) {
  return (
    <svg
      ref={ref}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={color}
      aria-hidden="true"
      {...props}
    >
      <g transform={mirrored ? 'translate(24) scale(-1 1)' : undefined}>
        <path d="M9.65 3.4h2.65v2.45H9.65zM3.4 6.35h2.65V8.8H3.4zm3.12 0h2.65V8.8H6.52zm3.13 0h2.65V8.8H9.65zM.27 9.3h2.65v2.45H.27zm3.13 0h2.65v2.45H3.4zm3.12 0h2.65v2.45H6.52zm3.13 0h2.65v2.45H9.65zm3.12 0h2.65v2.45h-2.65z" />
        <path d="M.2 12.35H14c2.1 0 3.1-.2 4.15-.78-.85-1.32-.82-3.09.18-4.67 1.6.89 2.35 1.89 2.55 3.32 1.13-.22 2.11-.1 3.12.43-.55 1.68-2.14 2.6-4.15 2.6C18.52 17.6 14.76 21 8.1 21 3.12 21 .2 17.68.2 12.35Z" />
      </g>
    </svg>
  );
});
