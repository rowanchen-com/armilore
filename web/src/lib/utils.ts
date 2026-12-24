import { createCn } from 'cn/config';

/**
 * Joins class names (clsx semantics) and resolves Tailwind conflicts (tailwind-merge semantics).
 *
 * It is configured with the custom theme tokens declared in `styles/globals.css`, so overrides
 * such as `cn('text-sm', 'text-title')` or `cn('h-control', 'h-8')` keep the last class. Import
 * `cn` from here, not from the `cn` package directly: the package default does not know these
 * tokens and would treat `text-title` as a color.
 */
export const cn = createCn({
  extend: {
    theme: {
      text: ['2xs', 'title', 'kpi'],
      spacing: [
        'control',
        'topbar',
        'footer',
        'sidebar',
        'sidebar-collapsed',
        'page',
        'card',
        'grid',
        'gauge',
        'chart',
      ],
      container: ['login'],
      animate: ['page-enter', 'progress'],
      ease: ['snappy'],
    },
  },
});
