import { useSuspenseState } from "../component";
import type { HollowChild } from "../jsx-runtime";

export interface SuspenseProps {
  children?: HollowChild;
  fallback?: HollowChild;
}

/** Shows fallback content while a descendant suspends on a Promise. */
export function Suspense({ children, fallback = null }: SuspenseProps): HollowChild {
  const state = useSuspenseState();
  return state.pending ? fallback : children;
}

(Suspense as unknown as { __hollowSuspense?: boolean }).__hollowSuspense = true;
