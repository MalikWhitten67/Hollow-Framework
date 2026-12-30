import { shallowEqual, type MemoConfig } from "./memo";
import { requestRender } from "./render-scheduler";
import { recordComponentRender } from "./devtools";

export interface HookSlot {
  type: string;
  value: unknown;
  /** State/reducer updates queued until the next render phase. */  pending?: Array<(value: unknown) => unknown>;  /** Component that owns this hook slot. */
  instance?: ComponentInstance;
}

interface ErrorBoundaryInternalState {
  failed: boolean;
  error: unknown;
  reset: () => void;
}

/** State exposed to an ErrorBoundary component for its fallback. */
export interface ErrorBoundaryState {
  readonly failed: boolean;
  readonly error: unknown;
  reset(): void;
}

export interface ComponentInstance {
  id: string;
  type: Function;
  hooks: HookSlot[];
  hookIndex: number;
  mounted: boolean;
  /** Set by this component's own state setters; forces a re-render past memo(). */
  dirty?: boolean;
  /** Previous props / output of a memo() component, for bailout. */
  memoProps?: Record<string, unknown>;
  /** Props of the most recent render (read by the component inspector). */
  props?: Record<string, unknown>;
  /** Extra positional arguments (e.g. a forwarded ref) considered by memo(). */
  memoExtra?: unknown[];
  memoResult?: unknown;
  suspense?: { pending: boolean; promise?: PromiseLike<unknown> };  /** ErrorBoundary bookkeeping; present only on boundary instances. */
  boundary?: ErrorBoundaryInternalState;
}

/** A component that produced output in the current render pass (including memo pass-throughs). */
export interface RenderedComponentRecord {
  id: string;
  name: string;
}

const instances = new Map<string, ComponentInstance>();
const unmountedInstances: ComponentInstance[] = [];
const instanceScopes: Set<ComponentInstance>[] = [];
let recordedComponents: RenderedComponentRecord[] | null = null;
let lastRenderedComponents: RenderedComponentRecord[] = [];

function componentNameFromId(id: string): string {
  const separator = id.lastIndexOf(":");
  const name = separator >= 0 ? id.slice(separator + 1) : "";
  return name || "Anonymous";
}

/** Components that rendered (or hit the memo cache) in the last completed render pass. */
export function getRenderedComponents(): readonly RenderedComponentRecord[] {
  return lastRenderedComponents;
}

export function getComponentInstances() {
  return instances.values();
}

export function takeUnmountedComponents() {
  return unmountedInstances.splice(0);
}

let currentComponent: ComponentInstance | null = null;
let renderingComponents = false;
export function getCurrentComponent() {
  return currentComponent;
}
/** Applies state updates queued for an instance before it renders. */export function applyPendingUpdates(instance: ComponentInstance): void {  for (const slot of instance.hooks) {    const pending = slot.pending;    if (!pending?.length) continue;    let value = slot.value;    for (const update of pending) value = update(value);    slot.value = value;    slot.pending = undefined;    instance.dirty = true;  }}
export function beginComponentPass() {
  renderingComponents = true;
  recordedComponents = [];
  for (const instance of instances.values()) {
    instance.mounted = false;
  }
}

export function endComponentPass() {
  if (!renderingComponents) return;

  for (const [id, instance] of instances) {
    if (!instance.mounted) {
      unmountedInstances.push(instance);
      instances.delete(id);
    }
  }

  // Components that kept their previous output (memo hit) did not re-run, so
  // they were not recorded during resolve; append the remaining live instances.
  const rendered = recordedComponents ?? [];
  const seen = new Set(rendered.map((record) => record.id));
  const merged = rendered.slice();
  for (const id of instances.keys()) {
    if (seen.has(id)) continue;
    seen.add(id);
    merged.push({ id, name: componentNameFromId(id) });
  }
  lastRenderedComponents = merged;
  recordedComponents = null;
  renderingComponents = false;
}

/** Starts recording every instance touched while resolving one boundary's children. */
export function pushInstanceScope(): Set<ComponentInstance> {
  const scope = new Set<ComponentInstance>();
  instanceScopes.push(scope);
  return scope;
}

export function popInstanceScope(scope: Set<ComponentInstance>): void {
  const index = instanceScopes.lastIndexOf(scope);
  if (index >= 0) instanceScopes.splice(index, 1);
}

/** Removes a failed subtree's instances and queues their effects for cleanup. */
/**
 * Drops every component instance so the next render mounts a fresh tree with
 * initial state (used by hot reload). Queued effect cleanups for the dropped
 * instances still run on the next commit.
 */
export function resetComponentInstances(): void {
  for (const instance of instances.values()) {
    instance.mounted = false;
    unmountedInstances.push(instance);
  }
  instances.clear();
  currentComponent = null;
  recordedComponents = null;
  lastRenderedComponents = [];
}

export function unmountInstances(targets: Iterable<ComponentInstance>): void {
  for (const instance of targets) {
    if (instances.get(instance.id) !== instance) continue;
    instance.mounted = false;
    instances.delete(instance.id);
    unmountedInstances.push(instance);
  }
}

function recordInstance(instance: ComponentInstance): void {
  for (const scope of instanceScopes) scope.add(instance);
}

function acquireInstance(type: Function, id: string): ComponentInstance {
  let instance = instances.get(id);

  if (instance && instance.type !== type) {
    instance.mounted = false;
    unmountedInstances.push(instance);
    instances.delete(id);
    instance = undefined;
  }

  if (!instance) {
    instance = {
      id,
      type,
      hooks: [],
      hookIndex: 0,
      mounted: true,
    };

    instances.set(id, instance);
  }
  // Direct callers of render() may omit beginRender(); preserve the same  // render-phase behavior by applying queued updates lazily here.  applyPendingUpdates(instance);
  return instance;
}

function sameExtra(previous: unknown[] | undefined, next: unknown[]): boolean {
  if (next.length === 0 && previous === undefined) return true;
  if (!previous || previous.length !== next.length) return false;
  return previous.every((value, index) => Object.is(value, next[index]));
}

function renderInstance(
  instance: ComponentInstance,
  type: Function,
  props: Record<string, unknown>,
  extra: unknown[] = []
): unknown {
  recordInstance(instance);

  const memoConfig = (type as { __hollowMemo?: MemoConfig }).__hollowMemo;
  if (
    memoConfig &&
    instance.memoProps !== undefined &&
    !instance.dirty &&
    shallowEqual(instance.memoProps, props, memoConfig.compare) &&
    sameExtra(instance.memoExtra, extra)
  ) {
    // Same props and none of its own state changed: reuse the previous output.
    instance.mounted = true;
    instance.hookIndex = 0;
    return instance.memoResult;
  }

  instance.mounted = true;
  instance.dirty = false;
  instance.hookIndex = 0;
  instance.props = props;
  recordedComponents?.push({ id: instance.id, name: componentNameFromId(instance.id) });
  recordComponentRender(componentNameFromId(instance.id));

  const parent = currentComponent;
  currentComponent = instance;

  try {
    // Forward-ref components take the ref as a second argument.
    const output = extra.length > 0 ? (type as any)(props, ...extra) : type(props);
    if (memoConfig) {
      instance.memoProps = props;
      instance.memoExtra = extra;
      instance.memoResult = output;
    }
    return output;
  } catch (error) {
    // Retry on the next pass instead of reusing output from before the failure.
    if (memoConfig) instance.dirty = true;
    throw error;
  } finally {
    currentComponent = parent;
  }
}

export function renderComponent(
  type: Function,
  props: Record<string, unknown>,
  id: string,
  extra?: unknown[]
): unknown {
  const instance = acquireInstance(type, id);
  return renderInstance(instance, type, props, extra);
}

/**
 * Renders an ErrorBoundary component's own view. `failed` reports whether it
 * was already showing its fallback before this call, so the renderer knows
 * whether errors from its output belong to the boundary or to an outer one.
 */
export function renderBoundaryComponent(
  type: Function,
  props: Record<string, unknown>,
  id: string
): { output: unknown; failed: boolean } {
  const instance = acquireInstance(type, id);
  const failed = Boolean(instance.boundary?.failed);
  const output = renderInstance(instance, type, props);
  return { output, failed };
}

function ensureBoundaryState(instance: ComponentInstance): ErrorBoundaryInternalState {
  if (instance.boundary) return instance.boundary;

  const state: ErrorBoundaryInternalState = {
    failed: false,
    error: undefined,
    reset: () => {
      if (!state.failed) return;
      state.failed = false;
      state.error = undefined;
      instance.dirty = true;
      requestRender();
    },
  };
  instance.boundary = state;
  return state;
}

/** Boundary state hook used by the built-in ErrorBoundary component. */
export function useErrorBoundaryState(): ErrorBoundaryState {
  if (!currentComponent) {
    throw new Error("ErrorBoundary must be rendered as a component.");
  }
  return ensureBoundaryState(currentComponent);
}
export interface SuspenseState {  pending: boolean;}export function useSuspenseState(): SuspenseState {  if (!currentComponent) throw new Error("Suspense must be rendered as a component.");  const instance = currentComponent;  if (!instance.suspense) instance.suspense = { pending: false };  return instance.suspense;}export function suspendBoundary(id: string, promise: PromiseLike<unknown>): void {  const instance = instances.get(id);  if (!instance) return;  const state = instance.suspense ?? (instance.suspense = { pending: false });  if (state.promise === promise && state.pending) return;  state.pending = true;  state.promise = promise;  promise.then(    () => {      if (state.promise !== promise) return;      state.pending = false;      state.promise = undefined;      instance.dirty = true;      requestRender();    },    () => {      if (state.promise !== promise) return;      state.pending = false;      state.promise = undefined;      instance.dirty = true;      requestRender();    },  );}
/** Records a descendant failure on a boundary instance so its next render shows the fallback. */
export function failBoundary(id: string, error: unknown): void {
  const instance = instances.get(id);
  if (!instance) return;
  const state = ensureBoundaryState(instance);
  state.failed = true;
  state.error = error;
  instance.dirty = true;
}

