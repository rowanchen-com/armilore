import { useEffect, useState } from 'react';

import { subscribePending } from '@/lib/api';

/** Delay before the progress bar appears, so fast requests never flash it. */
const SHOW_DELAY_MS = 160;

/** True while a non-silent API request has been pending for longer than 160ms. */
export function useRequestProgress() {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsubscribe = subscribePending((count) => {
      if (count > 0) {
        timer ??= setTimeout(() => setVisible(true), SHOW_DELAY_MS);
        return;
      }
      if (timer) clearTimeout(timer);
      timer = null;
      setVisible(false);
    });
    return () => {
      unsubscribe();
      if (timer) clearTimeout(timer);
    };
  }, []);

  return visible;
}
