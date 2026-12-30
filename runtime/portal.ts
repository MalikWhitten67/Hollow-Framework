import type { HollowChild, HollowElement } from "./jsx-runtime";

const portalType = Symbol.for("hollow.portal");
let nextRootId = 1;
const defaultModalRoot: PortalRoot = { id: "modal-default", kind: "modal" };

export interface PortalRoot {
  readonly id: string;
  readonly kind: "modal" | "portal";
}

/** Creates a named top-level layer for dialogs, popovers, and other overlays. */
export function createModalRoot(): PortalRoot {
  return { id: `modal-${nextRootId++}`, kind: "modal" };
}

export function createPortalRoot(): PortalRoot {
  return { id: `portal-${nextRootId++}`, kind: "portal" };
}

/** Renders children in the root layer, above the normal application tree. */
export function createPortal(children: HollowChild, root: PortalRoot = defaultModalRoot): HollowElement {
  return {
    type: portalType as unknown as (props: Record<string, unknown>) => HollowChild,
    key: root.id,
    props: { children, __hollowPortalRoot: root },
  };
}

export function isPortalType(type: unknown): boolean {
  return type === portalType;
}
