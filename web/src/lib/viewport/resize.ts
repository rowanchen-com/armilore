// ResizeObserver can fire again when its callback writes layout. Apply only the
// latest dimensions outside the observer and skip hidden or detached elements.
export function observeSize(element: HTMLElement, update: (width: number, height: number) => void) {
  let frame = 0;
  let lastWidth = 0;
  let lastHeight = 0;
  let lastUpdate = -Infinity;
  let stopped = false;

  function flush(now: number) {
    frame = 0;
    if (stopped || !element.isConnected) return;
    if (now - lastUpdate < 15) {
      frame = requestAnimationFrame(flush);
      return;
    }
    const width = element.clientWidth;
    const height = element.clientHeight;
    if (width === lastWidth && height === lastHeight) return;
    lastWidth = width;
    lastHeight = height;
    if (width <= 0 || height <= 0) return;
    lastUpdate = now;
    update(width, height);
  }

  const observer = new ResizeObserver(() => {
    if (!stopped && !frame) frame = requestAnimationFrame(flush);
  });
  observer.observe(element);
  return () => {
    stopped = true;
    observer.disconnect();
    cancelAnimationFrame(frame);
  };
}
