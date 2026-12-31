/**
 * Network- and route-driven top progress store.
 * Drives a single full-viewport progress bar across the top edge of the browser:
 * - Stays quiet during silent background polling.
 * - Only route loads and explicitly tracked page data participate.
 * - Gives cached route transitions a crisp, brief glide without blocking clicks.
 */

export interface TopProgressSnapshot {
  visible: boolean;
  progress: number;
  finishing: boolean;
}

const listeners = new Set<() => void>();
const SHOW_DELAY_MS = 160;
let activeCount = 0;
let pulseTimer: ReturnType<typeof globalThis.setTimeout> | undefined;
let trickleTimer: ReturnType<typeof globalThis.setInterval> | undefined;
let hideTimer: ReturnType<typeof globalThis.setTimeout> | undefined;
let resetTimer: ReturnType<typeof globalThis.setTimeout> | undefined;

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
    if (activeCount <= 0 && pulseTimer === undefined) {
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
    snapshot.visible && snapshot.progress < 100
      ? Math.max(snapshot.progress, initialProgress)
      : initialProgress;
  emit({
    visible: true,
    progress: nextProgress,
    finishing: false,
  });
  startTrickle();
}

function maybeFinish(aborted = false) {
  if (activeCount > 0) return;
  if (pulseTimer !== undefined) {
    if (!aborted) return;
    globalThis.clearTimeout(pulseTimer);
    pulseTimer = undefined;
  }
  stopTrickle();
  if (aborted) {
    clearCompletionTimers();
    if (snapshot.visible) emit({ visible: false, progress: 0, finishing: false });
    return;
  }
  if (!snapshot.visible || snapshot.progress === 100) return;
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
      // A new request still below the threshold must not prolong a previous fade.
      emit({ visible: false, progress: 0, finishing: false });
    }, 220);
  }, 150);
}

/**
 * Starts tracking a foreground async operation (API request or lazy chunk).
 * Returns an idempotent disposer that must be called in `finally`.
 */
export function beginTopProgress(): (aborted?: boolean) => void {
  activeCount += 1;
  // Each request earns its own delay. Overlapping short requests must stay invisible.
  const timer = globalThis.setTimeout(() => activate(18), SHOW_DELAY_MS);
  let finished = false;
  return (aborted = false) => {
    if (finished) return;
    finished = true;
    globalThis.clearTimeout(timer);
    activeCount -= 1;
    maybeFinish(aborted);
  };
}

/**
 * Pulses the browser-top bar on route navigation. If a slow request or chunk is in flight,
 * the bar seamlessly stays active until all foreground work completes.
 */
export function pulseRouteProgress(): void {
  if (pulseTimer !== undefined) globalThis.clearTimeout(pulseTimer);
  activate(26);
  pulseTimer = globalThis.setTimeout(() => {
    pulseTimer = undefined;
    maybeFinish();
  }, SHOW_DELAY_MS);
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
