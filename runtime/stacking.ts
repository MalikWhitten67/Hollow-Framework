import type { LayoutNode } from "./layout";

/**
 * Nodes that float above the normal tree: positioned (absolute/fixed) with a
 * positive z-index. They paint after regular content and are hit-tested first,
 * so a popup is not covered by later siblings or clipped by an ancestor's
 * overflow. Regular positioned children without z-index keep the old local
 * paint order.
 */
export function isOverlayNode(node: Pick<LayoutNode, "position" | "zIndex">): boolean {
  return (
    (node.position === "absolute" || node.position === "fixed") &&
    typeof node.zIndex === "number" &&
    node.zIndex > 0
  );
}
