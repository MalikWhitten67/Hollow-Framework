import { getCurrentComponent, getComponentInstances, takeUnmountedComponents, applyPendingUpdates } from "./component";
import type { HollowContext } from "./jsx-runtime";
import { requestRender } from "./render-scheduler";
import {
  commitHostRefs,
  commitImperativeSlot,
  createImperativeSlotState,
  detachImperativeSlot,
  updateImperativeSlotState,
  type ImperativeSlotState,
  type Ref,
} from "./refs";
export { setRenderScheduler, batchUpdates } from "./render-scheduler";
type StateSetter<T> = (value: T | ((previous: T) => T)) => void;
type EffectCleanup = () => void;
type EffectCallback = () => void | EffectCleanup;
interface EffectHook {
  /** Latest create callback from the most recent render. */
  create: EffectCallback;
  /** Dependencies passed to the most recent render. */
  deps: unknown[] | undefined;
  /** Cleanup returned by the last committed run of the effect. */
  cleanup?: EffectCleanup;
  /** Dependencies of the last committed run of the effect. */
  committedDeps: unknown[] | undefined;
  /** True once create() has been attempted, successfully or not. */
  ran: boolean;
  /** A render has proposed this effect since the last flush. */
  pending: boolean;
}
export function beginRender() {
  // Render phase: apply all updates queued since the previous commit before
  // any component reads its hooks. This makes several setters one transaction.
  for (const instance of getComponentInstances()) {
    applyPendingUpdates(instance);
  }
}
function getHookSlot(type: string): any {
  const instance = getCurrentComponent();
  if (!instance) throw new Error(type + "() must be called inside a component.");
  const index = instance.hookIndex++;
  let slot = instance.hooks[index];
  if (!slot) { slot = { type, value: undefined }; instance.hooks[index] = slot; }
  else if (slot.type !== type) throw new Error("Hook order changed in component " + instance.id + ".");
  // Remember the owner so state setters can mark it dirty (needed so memo()
  // does not swallow re-renders caused by the component's own state).
  if (!slot.instance) slot.instance = instance;
  return slot;
}
export function useState<T>(initialValue: T | (() => T)): [T, StateSetter<T>] {
  const slot = getHookSlot("state");
  if (!slot.__initialized) {
    slot.value = typeof initialValue === "function" ? (initialValue as () => T)() : initialValue;
    slot.__initialized = true;
  }
  const setState: StateSetter<T> = nextValue => {
    const pending = (slot.pending ?? []) as Array<(value: unknown) => unknown>;
    let current = slot.value as T;
    for (const update of pending) current = update(current) as T;
    const update = typeof nextValue === "function"
      ? (nextValue as (previous: T) => T)
      : () => nextValue;
    const next = update(current);
    if (Object.is(current, next)) return;
    pending.push(update as (value: unknown) => unknown);
    slot.pending = pending; slot.instance.dirty = true; requestRender();
  };
  return [slot.value as T, setState];
}
export interface MutableRefObject<T> { current: T }
export function useContext<T>(context: HollowContext<T>): T {
  getHookSlot("context");
  return context._currentValue;
}
export function useId(): string {
  const instance = getCurrentComponent();
  if (!instance) throw new Error("useId() must be called inside a component.");
  const slot = getHookSlot("id");
  if (!slot.__initialized) { slot.value = "hollow-" + instance.id + "-" + (instance.hookIndex - 1); slot.__initialized = true; }
  return slot.value as string;
}
export function useRef<T>(initialValue: T): MutableRefObject<T> {
  const slot = getHookSlot("ref");
  if (!slot.__initialized) { slot.value = { current: initialValue }; slot.__initialized = true; }
  return slot.value as MutableRefObject<T>;
}
function dependenciesChanged(previous: unknown[] | undefined, next: unknown[] | undefined): boolean {
  if (next === undefined) return true;
  if (previous === undefined || previous.length !== next.length) return true;
  return next.some((value, index) => !Object.is(value, previous[index]));
}
export function useMemo<T>(factory: () => T, dependencies: unknown[]): T {
  const slot = getHookSlot("memo");
  if (!slot.__initialized || dependenciesChanged(slot.deps, dependencies)) {
    slot.value = factory(); slot.deps = dependencies.slice(); slot.__initialized = true;
  }
  return slot.value as T;
}
export function useCallback<T extends (...args: any[]) => any>(callback: T, dependencies: unknown[]): T {
  return useMemo(() => callback, dependencies);
}
export function useReducer<S, A>(reducer: (state: S, action: A) => S, initialState: S): [S, (action: A) => void] {
  const slot = getHookSlot("reducer");
  if (!slot.__initialized) { slot.value = initialState; slot.__initialized = true; }
  const dispatch = (action: A) => {
    const pending = (slot.pending ?? []) as Array<(value: unknown) => unknown>;
    let current = slot.value as S;
    for (const update of pending) current = update(current) as S;
    const next = reducer(current, action);
    if (Object.is(current, next)) return;
    pending.push(value => reducer(value as S, action));
    slot.pending = pending; slot.instance.dirty = true; requestRender();
  };
  return [slot.value as S, dispatch];
}
export function useEffect(create: EffectCallback, dependencies?: unknown[]): void {
  const slot = getHookSlot("effect");
  if (!slot.__initialized) {
    slot.value = {
      create,
      deps: dependencies?.slice(),
      committedDeps: undefined,
      ran: false,
      pending: true,
    } as EffectHook;
    slot.__initialized = true;
    return;
  }
  const effect = slot.value as EffectHook;
  // Keep the latest callback and deps from every render. Whether the effect
  // runs is decided at flush against the deps of the last committed run, so a
  // render that fails before commit never runs an effect or moves that baseline.
  effect.create = create;
  effect.deps = dependencies?.slice();
  effect.pending = true;
}
/**
 * Exposes an imperative handle to a parent's ref. The handle is created after
 * layout (before effects run), detached when the component unmounts, and
 * recreated when `dependencies` or `ref` change. Omitting dependencies
 * recreates it on every render.
 */
export function useImperativeHandle<T, R extends T>(
  ref: Ref<T>,
  create: () => R,
  dependencies?: unknown[],
): void {
  const slot = getHookSlot("imperative");
  if (!slot.__initialized) {
    slot.value = createImperativeSlotState(ref as Ref<unknown>, create as () => unknown, dependencies);
    slot.__initialized = true;
    return;
  }
  const state = slot.value as ImperativeSlotState;
  const changed = !Object.is(state.ref, ref) || dependenciesChanged(state.deps, dependencies);
  updateImperativeSlotState(state, ref as Ref<unknown>, create as () => unknown, dependencies, changed);
}

type ErrorRecorder = (error: unknown) => void;

function runEffectCleanup(effect: EffectHook, recordError: ErrorRecorder): void {
  const cleanup = effect.cleanup;
  effect.cleanup = undefined;
  if (!cleanup) return;
  try { cleanup(); } catch (error) { recordError(error); }
}

/** Cleans up every unmounted instance, continuing past a throwing cleanup. */
function drainUnmountedInstances(recordError: ErrorRecorder): void {
  for (const instance of takeUnmountedComponents()) for (const slot of instance.hooks) {
    if (slot.type === "imperative") {
      try { detachImperativeSlot(slot.value as ImperativeSlotState); } catch (error) { recordError(error); }
      continue;
    }
    if (slot.type !== "effect") continue;
    const effect = slot.value as EffectHook;
    // A queued effect that never ran is simply dropped; only a committed
    // effect's cleanup is invoked, and clearing it makes cleanup run once.
    effect.pending = false;
    runEffectCleanup(effect, recordError);
  }
}

function createErrorRecorder(): { record: ErrorRecorder; throwIfAny(): void } {
  let failed = false;
  let firstError: unknown;
  return {
    record(error) {
      if (failed) return;
      failed = true;
      firstError = error;
    },
    throwIfAny() {
      if (failed) throw firstError;
    },
  };
}

/**
 * Drops effect candidates proposed by a render pass that failed before commit.
 * Previously committed effects are untouched and keep their cleanups.
 */
export function discardPendingEffects(): void {
  for (const instance of getComponentInstances()) for (const slot of instance.hooks) {
    if (slot.type !== "effect") continue;
    (slot.value as EffectHook).pending = false;
  }
}

/**
 * Runs effect cleanups and detaches imperative handles for instances already
 * queued as unmounted. Used when a render throws outside an ErrorBoundary and
 * no commit will follow; every cleanup is attempted and the first error is
 * rethrown once the queue is drained.
 */
export function flushUnmountCleanups(): void {
  const errors = createErrorRecorder();
  drainUnmountedInstances(errors.record);
  errors.throwIfAny();
}

export function flushEffects(): void {
  const errors = createErrorRecorder();

  // Unmount first: clean up effects and release imperative handles before new
  // effects or handles attach. A throwing cleanup must not skip the rest.
  drainUnmountedInstances(errors.record);

  const mounted = Array.from(getComponentInstances());
  // Imperative handles attach before passive effects, so an effect can use a
  // handle exposed by a child that committed in the same frame.
  for (const instance of mounted) for (const slot of instance.hooks) {
    if (slot.type !== "imperative") continue;
    try { commitImperativeSlot(slot.value as ImperativeSlotState); } catch (error) { errors.record(error); }
  }
  for (const instance of mounted) for (const slot of instance.hooks) {
    if (slot.type !== "effect") continue;
    const effect = slot.value as EffectHook;
    if (!effect.pending) continue;
    effect.pending = false;
    // Dependency change check is against the last committed run, not the
    // previous render, so a render that never committed cannot force a rerun.
    if (effect.ran && !dependenciesChanged(effect.committedDeps, effect.deps)) continue;
    const deps = effect.deps;
    // Clean up the previous run before starting the next one, even if that
    // cleanup throws; the new effect still runs and later effects still flush.
    runEffectCleanup(effect, errors.record);
    // Record this run before create() so a throwing effect is not retried on
    // every commit and its committed deps stay in sync with its cleanup slot.
    effect.ran = true;
    effect.committedDeps = deps;
    try {
      const cleanup = effect.create();
      if (typeof cleanup === "function") effect.cleanup = cleanup;
    } catch (error) {
      errors.record(error);
    }
  }
  errors.throwIfAny();
}

/**
 * Commit phase: attach/detach host element refs against the latest layout,
 * attach imperative handles, then run unmount cleanups and newly queued effects.
 */
export function commitRender(): void {
  commitHostRefs();
  flushEffects();
}
