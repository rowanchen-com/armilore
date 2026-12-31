/**
 * Network- and route-driven top progress store.
 * Drives a single full-viewport progress bar across the top edge of the browser:
 * - Stays quiet during silent background polling.
 * - Tracks real slow foreground API requests and Suspense chunk loads smoothly.
 * - Gives cached route transitions a crisp, brief glide without blocking clicks.
 */

export interface TopProgressSnapshot {
  visible: boolean;
  progress: number;
  finishing: boolean;
}

const listeners = new Set<() => void>();
let activeCount = 0;
let pulseTimer: ReturnType<typeof globalThis.setTimeout> | undefined;
let trickleTimer: ReturnType<typeof globalThis.setInterval> | undefined;
let hideTimer: ReturnType<typeof globalThis.setTimeout> | undefined;
let resetTimer: ReturnType<typeof globalThis.setTimeout> | undefined;
let pulsing = false;

let snapshot: TopProgressSnapshot = {
  visible: false,
  progress: 0,
  finishing: false,
};

function emit(next: TopProgressSnapshot) {
  snapshot = next;
  for (const listener of listeners) listener();
}

function clearCompletionTimers() {
  if (hideTimer !== undefined) {
    globalThis.clearTimeout(hideTimer);
    hideTimer = undefined;
  }
  if (resetTimer !== undefined) {
    globalThis.clearTimeout(resetTimer);
    resetTimer = undefined;
  }
}

function startTrickle() {
  if (trickleTimer !== undefined) return;
  trickleTimer = globalThis.setInterval(() => {
    if (activeCount <= 0 && !pulsing) {
      stopTrickle();
      return;
    }
    const current = snapshot.progress;
    if (current >= 92) return;
    const step = Math.max(1.2, (92 - current) * 0.14);
    emit({
      visible: true,
      progress: Math.min(92, current + step),
      finishing: false,
    });
  }, 180);
}

function stopTrickle() {
  if (trickleTimer !== undefined) {
    globalThis.clearInterval(trickleTimer);
    trickleTimer = undefined;
  }
}

function activate(initialProgress: number) {
  clearCompletionTimers();
  const nextProgress =
    snapshot.visible && !snapshot.finishing
      ? Math.max(snapshot.progress, initialProgress)
      : initialProgress;
  emit({
    visible: true,
    progress: nextProgress,
    finishing: false,
  });
  startTrickle();
}

function maybeFinish() {
  if (activeCount > 0 || pulsing) return;
  stopTrickle();
  if (!snapshot.visible) return;
  emit({
    visible: true,
    progress: 100,
    finishing: false,
  });
  clearCompletionTimers();
  hideTimer = globalThis.setTimeout(() => {
    hideTimer = undefined;
    emit({
      visible: true,
      progress: 100,
      finishing: true,
    });
    resetTimer = globalThis.setTimeout(() => {
      resetTimer = undefined;
      if (activeCount === 0 && !pulsing) {
        emit({ visible: false, progress: 0, finishing: false });
      }
    }, 220);
  }, 150);
}

/**
 * Starts tracking a foreground async operation (API request or lazy chunk).
 * Returns an idempotent disposer that must be called in `finally`.
 */
export function beginTopProgress(): () => void {
  activeCount += 1;
  activate(18);
  let finished = false;
  return () => {
    if (finished) return;
    finished = true;
    activeCount = Math.max(0, activeCount - 1);
    maybeFinish();
  };
}

/**
 * Pulses the browser-top bar on route navigation. If a slow request or chunk is in flight,
 * the bar seamlessly stays active until all foreground work completes.
 */
export function pulseRouteProgress(): void {
  if (pulseTimer !== undefined) globalThis.clearTimeout(pulseTimer);
  pulsing = true;
  activate(26);
  pulseTimer = globalThis.setTimeout(() => {
    pulseTimer = undefined;
    pulsing = false;
    maybeFinish();
  }, 160);
}

export function subscribeTopProgress(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getTopProgressSnapshot(): TopProgressSnapshot {
  return snapshot;
}
