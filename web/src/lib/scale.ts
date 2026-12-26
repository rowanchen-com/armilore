/**
 * Adaptive root font-size scaling for 2K/4K displays while keeping ultrawide monitors
 * bounded by a 16:9 equivalent viewport width so typography and spacing stay crisp.
 */
const SCALE_STEPS = [
  { minWidth: 3000, scale: 1.5 },
  { minWidth: 2200, scale: 1.25 },
];

let currentScale = 0;

function applyViewportScale() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const effectiveWidth = Math.min(window.innerWidth, (window.screen.height * 16) / 9);
  const next = SCALE_STEPS.find(({ minWidth }) => effectiveWidth >= minWidth)?.scale ?? 1;
  if (next === currentScale) return;
  currentScale = next;
  document.documentElement.style.fontSize = next === 1 ? '' : `${next * 100}%`;
}

export function initViewportScale() {
  applyViewportScale();
  let frame = 0;
  function onResize() {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      applyViewportScale();
    });
  }
  window.addEventListener('resize', onResize, { passive: true });
  if (import.meta.hot) {
    import.meta.hot.dispose(() => {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', onResize);
    });
  }
}
