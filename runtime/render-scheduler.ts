/**
 * Shared handle to the renderer's frame scheduler.
 *
 * Hooks and error-boundary resets call requestRender() after changing state;
 * hollow.ts registers the actual scheduler when a window is created.
 */
let scheduleRender: (() => void) | null = null;
let batchDepth = 0;
let renderPending = false;

export function setRenderScheduler(callback: () => void): void {
  scheduleRender = callback;
  if (batchDepth === 0 && renderPending) {
    renderPending = false;
    callback();
  }
}

export function requestRender(): void {
  if (batchDepth > 0) {
    renderPending = true;
    return;
  }
  scheduleRender?.();
}

/** Groups state updates into one scheduled render. */
export function batchUpdates<T>(updates: () => T): T {
  batchDepth++;
  try {
    return updates();
  } finally {
    batchDepth--;
    if (batchDepth === 0 && renderPending) {
      renderPending = false;
      scheduleRender?.();
    }
  }
}
