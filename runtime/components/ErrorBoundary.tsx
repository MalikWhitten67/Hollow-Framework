import { useErrorBoundaryState } from "../component";
import type { HollowChild } from "../jsx-runtime";

/** Static content, or a render function receiving the error and a reset callback. */
export type ErrorBoundaryFallback =
  | HollowChild
  | ((error: unknown, reset: () => void) => HollowChild);

export interface ErrorBoundaryProps {
  children?: HollowChild;
  /**
   * Shown in place of the subtree after a descendant throws. A function
   * receives the thrown value and `reset()`, which clears the error and
   * renders the children again on the next pass. Defaults to rendering nothing.
   */
  fallback?: ErrorBoundaryFallback;
  /** Called once per caught failure. A throwing callback is logged and ignored. */
  onError?: (error: unknown) => void;
  /** Called after reset() clears the error, just before the children render again. */
  onReset?: () => void;
}

/**
 * Catches errors thrown while rendering descendants and shows fallback content
 * instead, leaving the rest of the app running. The boundary does not catch
 * errors thrown by its own fallback; those bubble to the next boundary out.
 */
export function ErrorBoundary({
  children,
  fallback,
  onReset,
}: ErrorBoundaryProps): HollowChild {
  const state = useErrorBoundaryState();
  if (!state.failed) return children;

  const reset = () => {
    state.reset();
    onReset?.();
  };

  if (typeof fallback === "function") return fallback(state.error, reset);
  return fallback ?? null;
}

(ErrorBoundary as unknown as { __hollowErrorBoundary?: boolean }).__hollowErrorBoundary = true;
