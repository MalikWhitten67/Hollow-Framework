/**
 * Component memoization.
 *
 * `memo(Component, compare?)` wraps a function component so the runtime can
 * reuse its previous output when the parent re-renders with the same props
 * (shallow-compared with Object.is, or your own `compare`). A memoized
 * component still re-renders when its own state changes, when its context
 * value changes (the context Provider has different children), or when a
 * different key/position gives it a new identity.
 *
 * Like React's React.memo, children created inline are new objects on every
 * parent render, so a memoized parent normally wraps its children with
 * `useMemo`/`useCallback` or lives below the part of the tree that changes.
 */

export interface MemoConfig {
  compare?: (previous: Record<string, unknown>, next: Record<string, unknown>) => boolean;
}

/** Shallow equality over props, or the custom compare when provided. */
export function shallowEqual(
  previous: Record<string, unknown>,
  next: Record<string, unknown>,
  compare?: (previous: Record<string, unknown>, next: Record<string, unknown>) => boolean,
): boolean {
  if (compare) return Boolean(compare(previous, next));
  if (Object.is(previous, next)) return true;
  if (!previous || !next || typeof previous !== "object" || typeof next !== "object") return false;
  const previousKeys = Object.keys(previous);
  const nextKeys = Object.keys(next);
  if (previousKeys.length !== nextKeys.length) return false;
  for (const key of previousKeys) {
    if (!Object.prototype.hasOwnProperty.call(next, key)) return false;
    if (!Object.is(previous[key], next[key])) return false;
  }
  return true;
}

/**
 * Memoizes a function component. Returns a component with the same props type.
 *
 *   const Row = memo(function Row({ label }: { label: string }) { ... });
 *   const Row = memo(Row, (a, b) => a.item.id === b.item.id);
 */
export function memo<P extends object>(
  component: (props: P) => unknown,
  compare?: (previous: P, next: P) => boolean,
): (props: P) => unknown {
  const wrapped = function (props: P, ...extra: unknown[]) {
    return (component as unknown as (props: P, ...extra: unknown[]) => unknown)(props, ...extra);
  };
  try {
    Object.defineProperty(wrapped, "name", { value: component.name || "Memo" });
  } catch {
    // Older engines may refuse redefining name; the identity path still works.
  }
  // memo(forwardRef(...)) keeps forwarding the ref second argument so the
  // runtime can still call the inner render function with (props, ref).
  const forward = (component as unknown as { __hollowForwardRef?: unknown }).__hollowForwardRef;
  if (typeof forward === "function") {
    (wrapped as unknown as { __hollowForwardRef?: unknown }).__hollowForwardRef = forward;
  }
  (wrapped as unknown as { __hollowMemo: MemoConfig }).__hollowMemo = {
    compare: compare
      ? (previous, next) => compare(previous as P, next as P)
      : undefined,
  };
  return wrapped;
}
