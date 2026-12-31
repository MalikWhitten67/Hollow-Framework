import {
  Fragment,
  type HollowChild,
  type HollowElement,
} from "./jsx-runtime";
import {
  beginComponentPass,
  endComponentPass,
  renderComponent,
  renderBoundaryComponent,
  pushInstanceScope,
  popInstanceScope,
  unmountInstances,
  failBoundary,
  suspendBoundary,
  getRenderedComponents,
} from "./component";
import { isPortalType, type PortalRoot } from "./portal";
import { discardPendingHostRefs, setPendingHostRefs, type HostRefEntry } from "./refs";
import { discardPendingEffects } from "./hooks";
import { setInspectorRenderTree } from "./inspector";
import { reportDiagnostic } from "./devtools";
import { validateHostProps } from "./validate";

export interface RenderNode {
  type: string;
  props: Record<string, unknown>;
  children: (RenderNode | string | number)[];
}

function reportBoundaryError(onError: unknown, error: unknown): void {
  if (typeof onError !== "function") return;
  try {
    onError(error);
  } catch (callbackError) {
    try {
      console.error("[Hollow] ErrorBoundary onError callback threw:", callbackError);
    } catch {
      // No console on some embedded hosts.
    }
  }
}

function resolveErrorBoundary(
  type: Function,
  props: Record<string, unknown>,
  id: string,
  path: string
): (RenderNode | string | number)[] {
  // Render the boundary's own view first. Failures here (the boundary function
  // or a fallback render prop throwing) belong to an outer boundary, not self.
  const { output, failed } = renderBoundaryComponent(type, props, id);

  // Already tripped: this output is the fallback, so let its failures bubble.
  if (failed) return resolve(output as HollowChild, path + ".c");

  const scope = pushInstanceScope();
  try {
    const nodes = resolve(output as HollowChild, path + ".c");
    popInstanceScope(scope);
    return nodes;
  } catch (error) {
    popInstanceScope(scope);
    // Drop the failed subtree before painting the fallback: instances rendered
    // before the throw must not keep state or run pending effects.
    unmountInstances(scope);
    failBoundary(id, error);
    const boundaryName = id.slice(id.lastIndexOf(":") + 1) || "ErrorBoundary";
    const reason = error instanceof Error ? error.message || error.name : String(error);
    reportDiagnostic("error", "boundary", boundaryName + " caught: " + reason);
    reportBoundaryError(props.onError, error);

    // A failing fallback is not caught by this boundary; it bubbles outward.
    const fallback = renderBoundaryComponent(type, props, id);
    return resolve(fallback.output as HollowChild, path + ".c");
  }
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return typeof value === "object" && value !== null && typeof (value as any).then === "function";
}

function resolveSuspense(
  type: Function,
  props: Record<string, unknown>,
  id: string,
  path: string,
): (RenderNode | string | number)[] {
  const instanceOutput = renderComponent(type, props, id);
  const scope = pushInstanceScope();
  try {
    const nodes = resolve(instanceOutput as HollowChild, path + ".c");
    popInstanceScope(scope);
    return nodes;
  } catch (error) {
    popInstanceScope(scope);
    if (!isPromiseLike(error)) throw error;
    unmountInstances(scope);
    suspendBoundary(id, error);
    // The fallback is rendered outside this try so a failing fallback can be
    // handled by an outer Suspense boundary or the normal error overlay.
    const fallbackOutput = renderComponent(type, props, id);
    return resolve(fallbackOutput as HollowChild, path + ".c");
  }
}

interface PendingPortal { child: HollowChild; path: string; root: PortalRoot; }
let pendingPortals: PendingPortal[] = [];
/** Host element refs collected during the current render pass, or null outside one. */
let pendingHostRefs: HostRefEntry[] | null = null;

function resolve(child: HollowChild, path: string): (RenderNode | string | number)[] {
  if (child === null || child === undefined || typeof child === "boolean") return [];
  if (typeof child === "string" || typeof child === "number") return [child];
  if (Array.isArray(child)) {
    const seenKeys = new Set<string>();
    return child.flatMap((item, index) => {
      if (item && typeof item === "object" && !Array.isArray(item)) {
        const element = item as HollowElement;
        const key = element.key ?? element.props.key;
        if (key !== null && key !== undefined) {
          const keyText = String(key);
          if (seenKeys.has(keyText)) {
            reportDiagnostic("warn", "render", `Duplicate key "${keyText}" in sibling list at ${path}.`);
            try { console.warn(`[Hollow] Duplicate key "${keyText}" in sibling list at ${path}.`); } catch { /* embedded host */ }
          }
          seenKeys.add(keyText);
          return resolve(item, path + ".key:" + keyText);
        }
      }
      return resolve(item, path + "." + index);
    });
  }

  const element = child as HollowElement;
  const { type, props } = element;
  // Array reconciliation assigns keyed children a sibling-scoped path before
  // reaching this point. Unkeyed children retain their positional path.
  const identity = path;

  if (isPortalType(type)) {
    const root = props.__hollowPortalRoot as PortalRoot;
    pendingPortals.push({ child: props.children as HollowChild, path: identity + ".portal", root });
    return [];
  }

  if (type === Fragment) return resolve(props.children as HollowChild, identity + ".f");

  if (typeof type === "function") {
    const provider = (type as any).__hollowContext;
    if (provider) {
      const previous = provider._currentValue;
      provider._currentValue = props.value;
      try { return resolve(props.children as HollowChild, identity + ".provider"); }
      finally { provider._currentValue = previous; }
    }
    const id = identity + ":" + (type.name || "Anonymous");
    if (typeof (type as any).__hollowForwardRef === "function") {
      // forwardRef components receive (propsWithoutRef, ref) - keep ref out of
      // the props object so it cannot leak into DOM-like attributes.
      const { ref, ...rest } = props;
      const output = renderComponent(type, rest, id, [ref ?? null]);
      return resolve(output as HollowChild, identity + ".c");
    }
    if ((type as any).__hollowErrorBoundary) {
      return resolveErrorBoundary(type, props, id, identity);
    }
    if ((type as any).__hollowSuspense) {
      return resolveSuspense(type, props, id, identity);
    }
    const output = renderComponent(type, props, id);
    return resolve(output as HollowChild, identity + ".c");
  }

  const children = resolve(props.children as HollowChild, identity + ".h");
  const cleanProps = { ...props };
  delete cleanProps.children;
  delete cleanProps.key;
  const ref = cleanProps.ref;
  delete cleanProps.ref;
  cleanProps.__hollowPath = identity;
  validateHostProps(type, cleanProps, identity);
  if (ref !== null && ref !== undefined && pendingHostRefs) {
    pendingHostRefs.push({
      path: identity,
      ref: ref as HostRefEntry["ref"],
      type,
      id: typeof cleanProps.id === "string" ? cleanProps.id : undefined,
    });
  }
  return [{ type, props: cleanProps, children }];
}

export function render(element: HollowChild): RenderNode[] {
  beginComponentPass();
  pendingPortals = [];
  const collectedRefs: HostRefEntry[] = [];
  pendingHostRefs = collectedRefs;
  let result: RenderNode[];
  try {
    result = resolve(element, "root") as RenderNode[];
    for (const portal of pendingPortals) {
      result.push(...(resolve(portal.child, portal.path) as RenderNode[]));
    }
    // Only publish refs once the whole tree resolved; a failed render leaves
    // the previously committed refs untouched.
    setPendingHostRefs(collectedRefs);
  } catch (error) {
    // Failed render pass: no pending refs or effects from this pass may commit.
    discardPendingHostRefs();
    discardPendingEffects();
    throw error;
  }
  finally {
    pendingHostRefs = null;
    endComponentPass();
  }
  // Publish the host tree and rendered component names for the inspector.
  setInspectorRenderTree(result, getRenderedComponents());
  return result;
}
