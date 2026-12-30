import type { HollowChild } from "./jsx-runtime";
import type { LayoutNode } from "./layout";
import { blurNodeById, focusNodeById, isNodeFocused } from "./events";

/** A callback invoked with the node or handle when it attaches, and with null when it detaches. */
export type RefCallback<T> = (instance: T | null) => void;

/** A mutable ref object created by useRef() or by hand: `{ current: null }`. */
export interface RefObject<T> {
  current: T | null;
}

/** Anything accepted by a `ref` prop: a callback, a ref object, or nothing. */
export type Ref<T> = RefCallback<T> | RefObject<T> | null | undefined;

export interface HollowRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Imperative handle attached to an intrinsic host element (<box>, <row>, <text>,
 * <p>, <img>, ...). The same handle object stays attached across re-renders and
 * reads live layout, id, and focus state.
 */
export interface HollowNodeHandle {
  /** Host element name, e.g. "box" or "text". */
  readonly type: string;
  /** The element's id prop, if it has one. Focus tracking is keyed by id. */
  readonly id: string | undefined;
  /** Stable render path of the element within the Hollow tree. */
  readonly path: string;
  /** Layout rectangle in window coordinates, or null when not laid out (display: none or not yet laid out). */
  readonly rect: HollowRect | null;
  /** Moves keyboard focus to this node. Returns false when it has no id, is not focusable, or is not laid out. */
  focus(): boolean;
  /** Releases focus if this node currently holds it. */
  blur(): void;
  /** True when this node currently holds keyboard focus. */
  isFocused(): boolean;
}

export function isRefObject<T>(value: unknown): value is RefObject<T> {
  return typeof value === "object" && value !== null && "current" in (value as Record<string, unknown>);
}

/** Attaches or detaches a single ref value, preserving another owner's value on object refs. */
export function assignRef<T>(ref: Ref<T> | null | undefined, value: T | null): void {
  if (typeof ref === "function") {
    ref(value);
  } else if (isRefObject<T>(ref)) {
    if (value === null) {
      if (ref.current !== null) ref.current = null;
    } else {
      ref.current = value;
    }
  }
}

// --- Layout tree registry ---------------------------------------------------
// Layout runs after render() and before commitRender(); host handles read the
// latest layout through these maps so rect/focus always reflect the new frame.
let layoutTree: LayoutNode[] = [];
let layoutNodesByPath = new Map<string, LayoutNode>();

export function setLayoutTree(nodes: LayoutNode[]): void {
  const map = new Map<string, LayoutNode>();
  const visit = (items: LayoutNode[]) => {
    for (const item of items) {
      if (item.path) map.set(item.path, item);
      visit(item.children);
    }
  };
  visit(nodes);
  layoutTree = nodes;
  layoutNodesByPath = map;
}

/** Current laid-out tree (empty before the first calculateLayout call). */
export function getLayoutTree(): LayoutNode[] {
  return layoutTree;
}

export function findLayoutNodeByPath(path: string): LayoutNode | null {
  return layoutNodesByPath.get(path) ?? null;
}

// --- Host element refs ------------------------------------------------------
export interface HostRefEntry {
  path: string;
  ref: Ref<unknown>;
  type: string;
  id?: string;
}

interface HostRefRecord {
  ref: Ref<unknown>;
  handle: HollowNodeHandle;
  state: { type: string; id: string | undefined };
  path: string;
}

let pendingHostRefs: HostRefEntry[] = [];
let committedHostRefs = new Map<string, HostRefRecord>();

/** Called by the renderer after a successful render pass with the refs it found. */
export function setPendingHostRefs(entries: HostRefEntry[]): void {
  pendingHostRefs = entries;
}

/** Discards refs collected for a render that failed before commit. */
export function discardPendingHostRefs(): void {
  pendingHostRefs = [];
}

function createNodeHandle(path: string, state: { type: string; id: string | undefined }): HollowNodeHandle {
  return {
    get type() { return state.type; },
    get id() { return state.id; },
    path,
    get rect() {
      const node = layoutNodesByPath.get(path);
      return node ? { x: node.x, y: node.y, width: node.width, height: node.height } : null;
    },
    focus() { return focusNodeById(layoutTree, state.id); },
    blur() { blurNodeById(layoutTree, state.id); },
    isFocused() { return isNodeFocused(state.id); },
  };
}

function detachHostRecord(record: HostRefRecord): void {
  if (typeof record.ref === "function") {
    record.ref(null);
  } else if (isRefObject(record.ref) && record.ref.current === record.handle) {
    record.ref.current = null;
  }
}

function attachHostRecord(record: HostRefRecord): void {
  if (typeof record.ref === "function") {
    record.ref(record.handle);
  } else if (isRefObject(record.ref)) {
    record.ref.current = record.handle;
  }
}

/**
 * Commit phase for host element refs. Compares the refs collected by the last
 * successful render against the previously attached set: new nodes attach,
 * removed nodes detach with null, and nodes whose ref identity changed detach
 * the old ref and attach the new one. Handles are reused while the path and
 * ref stay the same.
 */
export function commitHostRefs(): void {
  const previous = committedHostRefs;
  const next = new Map<string, HostRefRecord>();

  for (const entry of pendingHostRefs) {
    const existing = previous.get(entry.path) ?? next.get(entry.path);
    if (existing && Object.is(existing.ref, entry.ref)) {
      existing.state.type = entry.type;
      existing.state.id = entry.id;
      next.set(entry.path, existing);
      continue;
    }
    if (existing) {
      // A keyed path must not normally occur twice; detach the stale owner.
      detachHostRecord(existing);
      previous.delete(existing.path);
    }
    const state = { type: entry.type, id: entry.id };
    const record: HostRefRecord = {
      ref: entry.ref,
      handle: createNodeHandle(entry.path, state),
      state,
      path: entry.path,
    };
    attachHostRecord(record);
    next.set(entry.path, record);
  }

  for (const [path, record] of previous) {
    if (!next.has(path)) detachHostRecord(record);
  }

  committedHostRefs = next;
  pendingHostRefs = [];
}

/** Detaches every committed host ref (used when the app window closes in tests). */
export function resetHostRefs(): void {
  for (const record of committedHostRefs.values()) detachHostRecord(record);
  committedHostRefs = new Map();
  pendingHostRefs = [];
  layoutTree = [];
  layoutNodesByPath = new Map();
}

// --- useImperativeHandle bookkeeping ----------------------------------------
export interface ImperativeSlotState {
  ref: Ref<unknown>;
  create: () => unknown;
  deps: unknown[] | undefined;
  pending: boolean;
  attached: boolean;
  attachedRef: Ref<unknown>;
  attachedHandle: unknown;
}

export function createImperativeSlotState(
  ref: Ref<unknown>,
  create: () => unknown,
  deps: unknown[] | undefined,
): ImperativeSlotState {
  return {
    ref,
    create,
    deps: deps?.slice(),
    pending: true,
    attached: false,
    attachedRef: null,
    attachedHandle: null,
  };
}

export function updateImperativeSlotState(
  state: ImperativeSlotState,
  ref: Ref<unknown>,
  create: () => unknown,
  deps: unknown[] | undefined,
  changed: boolean,
): void {
  state.ref = ref;
  state.create = create;
  if (!changed) return;
  state.deps = deps?.slice();
  state.pending = true;
}

export function detachImperativeSlot(state: ImperativeSlotState): void {
  if (!state.attached) {
    state.attachedHandle = null;
    return;
  }
  const oldRef = state.attachedRef;
  const oldHandle = state.attachedHandle;
  state.attached = false;
  state.attachedRef = null;
  state.attachedHandle = null;
  if (typeof oldRef === "function") {
    oldRef(null);
  } else if (isRefObject(oldRef) && oldRef.current === oldHandle) {
    oldRef.current = null;
  }
}

export function commitImperativeSlot(state: ImperativeSlotState): void {
  if (!state.pending) return;
  state.pending = false;
  detachImperativeSlot(state);
  const ref = state.ref;
  if (ref === null || ref === undefined) return;
  const handle = state.create();
  state.attached = true;
  state.attachedRef = ref;
  state.attachedHandle = handle;
  if (typeof ref === "function") {
    ref(handle);
  } else if (isRefObject(ref)) {
    ref.current = handle;
  }
}

/** Detaches every imperative handle owned by an unmounted component. */
export function detachImperativeSlots(states: Iterable<ImperativeSlotState>): void {
  for (const state of states) detachImperativeSlot(state);
}

// --- forwardRef -------------------------------------------------------------
export type ForwardRefRenderFunction<T, P = Record<string, unknown>> = (props: P, ref: Ref<T>) => HollowChild;

export interface ForwardRefComponent<P, T> {
  (props: P & { ref?: Ref<T> }): HollowChild;
  displayName?: string;
  /** Renderer hook: the inner render function receiving (props, ref). */
  __hollowForwardRef?: (props: Record<string, unknown>, ref: Ref<unknown>) => HollowChild;
}

/**
 * Wraps a render function that receives the forwarded ref as its second
 * argument, so a component can pass the ref on to a host element or expose an
 * imperative handle with useImperativeHandle().
 *
 *   const Field = forwardRef<TextInputHandle, TextInputProps>((props, ref) => (
 *     <TextInput {...props} ref={ref} />
 *   ));
 */
export function forwardRef<T, P = Record<string, unknown>>(
  render: ForwardRefRenderFunction<T, P>,
): ForwardRefComponent<P, T> {
  const component = function (props: P & { ref?: Ref<T> }, forwarded?: Ref<T>) {
    // The renderer strips ref from props and supplies it as the second
    // argument; a direct function call can still pass ref inside props.
    const ref = forwarded !== undefined ? forwarded : (props.ref ?? null);
    return render(props, ref);
  } as ForwardRefComponent<P, T>;
  try {
    Object.defineProperty(component, "name", { value: render.name || "ForwardRef" });
  } catch {
    // Older engines may refuse redefining name; identity still works.
  }
  component.__hollowForwardRef = render as (props: Record<string, unknown>, ref: Ref<unknown>) => HollowChild;
  return component;
}

/** Returns true when a component was created with forwardRef(). */
export function isForwardRefComponent(type: unknown): type is ForwardRefComponent<unknown, unknown> {
  return typeof type === "function" && typeof (type as ForwardRefComponent<unknown, unknown>).__hollowForwardRef === "function";
}
