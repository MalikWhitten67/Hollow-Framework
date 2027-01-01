import type { LayoutNode } from "./layout";
import { getScrollY, getScrollContainerY, getScrollContainerMax, applyScrollDeltaToContainer } from "./scroll";
import { isDragging } from "./scroll-drag";
import type { HollowInputEvent } from "./keyboard";
import { isOverlayNode } from "./stacking";
import { getFocusConfig } from "./a11y-config";
function containsPoint(node: LayoutNode, x: number, y: number): boolean {
  return x >= node.x && x < node.x + node.width && y >= node.y && y < node.y + node.height;
}
type ClipRect = { x: number; y: number; w: number; h: number };
function pointInClip(clip: ClipRect | undefined, x: number, y: number): boolean {
  return !clip || (x >= clip.x && x < clip.x + clip.w && y >= clip.y && y < clip.y + clip.h);
}
function intersectClip(node: LayoutNode, screenY: number, clip?: ClipRect): ClipRect {
  const own = { x: node.x, y: screenY, w: node.width, h: node.height };
  if (!clip) return own;
  const left=Math.max(clip.x,own.x),top=Math.max(clip.y,own.y);
  const right=Math.min(clip.x+clip.w,own.x+own.w),bottom=Math.min(clip.y+clip.h,own.y+own.h);
  return {x:left,y:top,w:Math.max(0,right-left),h:Math.max(0,bottom-top)};
}
function clipsOverflow(node: LayoutNode): boolean {
  return node.overflow === "hidden" || node.overflow === "auto" || node.overflow === "scroll";
}
type Hit = { node: LayoutNode; screenY: number; chain: LayoutNode[] };
type HitTarget = (node: LayoutNode) => boolean;

function isClickTarget(node: LayoutNode): boolean {
  return !!(node.onClick || node.focusable);
}

// Hover targets also include plain nodes that only listen for enter/leave, so a
// tooltip can wrap a non-interactive element.
function isHoverTarget(node: LayoutNode): boolean {
  return !!(node.onClick || node.focusable || node.onMouseEnter || node.onMouseLeave);
}

function hitNode(
  node: LayoutNode, x: number, y: number, parentScrollY: number, clip: ClipRect | undefined,
  ancestors: LayoutNode[], target: HitTarget
): Hit | null {
  if (!pointInClip(clip, x, y)) return null;
  const screenY = node.y - parentScrollY;
  const nextClip = clipsOverflow(node) ? intersectClip(node, screenY, clip) : clip;
  const childScrollY = parentScrollY + (node.scrollId ? getScrollContainerY(node.scrollId) : 0);
  const chain = [...ancestors, node];
  if (pointInClip(nextClip, x, y)) {
    for (let i = node.children.length - 1; i >= 0; i--) {
      const child = node.children[i];
      if (isOverlayNode(child)) continue;
      const found = hitNode(child, x, y, childScrollY, nextClip, chain, target);
      if (found) return found;
    }
  }
  if (node.visibility !== "hidden" && target(node) && containsPoint({ ...node, y: screenY }, x, y)) {
    return { node, screenY, chain };
  }
  return null;
}
function collectOverlayHits(
  nodes: LayoutNode[], parentScrollY: number,
  out: Array<{ node: LayoutNode; scrollY: number; order: number; chain: LayoutNode[] }>,
  ancestors: LayoutNode[] = []
): void {
  for (const node of nodes) {
    const chain = [...ancestors, node];
    // Fixed layers are anchored to the viewport and ignore ancestor page scroll.
    const baseScrollY = node.position === "fixed" ? 0 : parentScrollY;
    if (isOverlayNode(node)) out.push({ node, scrollY: baseScrollY, order: out.length, chain });
    const childScrollY = baseScrollY + (node.scrollId ? getScrollContainerY(node.scrollId) : 0);
    collectOverlayHits(node.children, childScrollY, out, chain);
  }
}
function findHitNode(
  nodes: LayoutNode[], x: number, y: number, parentScrollY: number, clip: ClipRect | undefined,
  target: HitTarget
): Hit | null {
  // Overlays (positioned + zIndex > 0) sit above regular content and ignore
  // ancestor overflow clips, matching the paint order in paint.ts.
  const overlays: Array<{ node: LayoutNode; scrollY: number; order: number; chain: LayoutNode[] }> = [];
  collectOverlayHits(nodes, parentScrollY, overlays);
  overlays.sort((a, b) => ((a.node.zIndex ?? 0) - (b.node.zIndex ?? 0)) || (a.order - b.order));
  for (let i = overlays.length - 1; i >= 0; i--) {
    const overlay = overlays[i];
    const hit = hitNode(overlay.node, x, y, overlay.scrollY, undefined, overlay.chain.slice(0, -1), target);
    if (hit) return hit;
    // A floating layer is a solid surface: clicks on its non-interactive area
    // are consumed by it instead of falling through to content underneath.
    // Hover follows the same rule so the page underneath is not highlighted
    // while the pointer is over an open popup.
    const screenY = overlay.node.y - overlay.scrollY;
    if (containsPoint({ ...overlay.node, y: screenY }, x, y)) {
      return { node: overlay.node, screenY, chain: overlay.chain };
    }
  }
  for (let i = nodes.length - 1; i >= 0; i--) {
    const node = nodes[i];
    if (isOverlayNode(node)) continue;
    const hit = hitNode(node, x, y, parentScrollY, clip, [], target);
    if (hit) return hit;
  }
  return null;
}
function findClickedNode(
  nodes: LayoutNode[], x: number, y: number, parentScrollY: number, clip?: ClipRect
): Hit | null {
  return findHitNode(nodes, x, y, parentScrollY, clip, isClickTarget);
}
function findScrollTargets(
  nodes:LayoutNode[],x:number,y:number,parentScrollY:number,clip:ClipRect|undefined,out:string[]
):void {
  for(let i=nodes.length-1;i>=0;i--){
    const node=nodes[i],screenY=node.y-parentScrollY;
    if(!pointInClip(clip,x,y))continue;
    const nextClip=clipsOverflow(node)?intersectClip(node,screenY,clip):clip;
    const childScrollY=parentScrollY+(node.scrollId?getScrollContainerY(node.scrollId):0);
    if(pointInClip(nextClip,x,y))findScrollTargets(node.children,x,y,childScrollY,nextClip,out);
    if(node.visibility!=="hidden"&&node.scrollId&&(node.overflow==="auto"||node.overflow==="scroll")&&
      containsPoint({...node,y:screenY},x,y)&&getScrollContainerMax(node.scrollId)>0)out.push(node.scrollId);
  }
}
function findScreenY(nodes:LayoutNode[],id:string|null,parentScrollY:number):number|undefined{
  if(!id)return undefined;
  for(const node of nodes){
    const screenY=node.y-parentScrollY;
    if(node.id===id)return screenY;
    const childOffset=parentScrollY+(node.scrollId?getScrollContainerY(node.scrollId):0);
    const found=findScreenY(node.children,id,childOffset);if(found!==undefined)return found;
  }
  return undefined;
}
let focusedId: string | null = null;
let hoveredId: string | null = null;
let activeId: string | null = null;
/** True while focus should show its ring (keyboard/programmatic focus, not pointer focus). */
let focusVisible = true;
/** Stack of modal focus scopes (container ids); Tab stays inside the top scope. */
const focusScopes: string[] = [];
/** Render paths of the hover chain (root -> hovered node), used to diff enter/leave. */
let hoveredKeys: string[] = [];
export function getFocusedId(): string | null { return focusedId; }
export function getHoveredId(): string | null { return hoveredId; }
export function getActiveId(): string | null { return activeId; }
/** Whether the focus ring should be drawn (false after pointer focus, true after keyboard input). */
export function isFocusVisible(): boolean { return focusVisible; }
export function setFocusVisible(visible: boolean): void { focusVisible = visible === true; }
/** Clears hover/active tracking (used between test trees and on reload). */
export function resetInteractionState(): void {
  hoveredKeys = [];
  hoveredId = null;
  activeId = null;
  focusVisible = true;
  focusScopes.length = 0;
}
function nodeKey(node: LayoutNode): string {
  return node.path ?? (node.id ? "id:" + node.id : "");
}
function indexByKey(nodes: LayoutNode[], out: Map<string, LayoutNode> = new Map()): Map<string, LayoutNode> {
  for (const node of nodes) {
    out.set(nodeKey(node), node);
    indexByKey(node.children, out);
  }
  return out;
}
export function updateInteractionState(nodes: LayoutNode[], x: number, y: number, isDown: boolean): boolean {
  const hit = findHitNode(nodes, x, y, getScrollY(), undefined, isHoverTarget);
  const chain = hit?.chain ?? [];
  const nextKeys = chain.map(nodeKey);
  const nextHover = hit?.node.id ?? null;
  const nextActive = isDown ? nextHover : null;
  const changed = nextHover !== hoveredId || nextActive !== activeId;
  const nextSet = new Set(nextKeys);
  const previousSet = new Set(hoveredKeys);
  if (hoveredKeys.length > 0 && hoveredKeys.some((key) => !nextSet.has(key))) {
    // Leave fires innermost first, like DOM mouseleave bubbling outwards. Look
    // the node up in the current layout so an unmounted node is simply skipped.
    const current = indexByKey(nodes);
    for (let i = hoveredKeys.length - 1; i >= 0; i--) {
      if (nextSet.has(hoveredKeys[i])) continue;
      current.get(hoveredKeys[i])?.onMouseLeave?.();
    }
  }
  if (chain.length > 0) {
    // Enter fires outermost first, like DOM mouseenter bubbling inwards.
    for (const node of chain) {
      if (!previousSet.has(nodeKey(node))) node.onMouseEnter?.();
    }
  }
  hoveredKeys = nextKeys;
  hoveredId = nextHover;
  activeId = nextActive;
  return changed;
}
function collectFocusable(nodes: LayoutNode[], out: LayoutNode[] = []): LayoutNode[] {
  for (const node of nodes) {
    if (node.visibility === "hidden" || node.ariaHidden === true) continue;
    if (node.focusable && node.id && node.disabled !== true) out.push(node);
    collectFocusable(node.children, out);
  }
  return out;
}
/** Collects tabbable nodes inside the active modal focus scope (or the whole tree). */
function collectTabScope(nodes: LayoutNode[]): LayoutNode[] {
  const scopeId = focusScopes.length > 0 ? focusScopes[focusScopes.length - 1] : null;
  if (scopeId) {
    const scope = findById(nodes, scopeId);
    if (scope) return collectFocusable(scope.children);
  }
  return collectFocusable(nodes);
}
/** Pushes a modal focus scope: Tab navigation is confined to the container until popped. */
export function pushFocusScope(containerId: string): void {
  if (!containerId) return;
  if (focusScopes[focusScopes.length - 1] !== containerId) focusScopes.push(containerId);
}
/** Pops a modal focus scope (the top one, or the matching container id when given). */
export function popFocusScope(containerId?: string): void {
  if (typeof containerId === "string") {
    const index = focusScopes.lastIndexOf(containerId);
    if (index >= 0) focusScopes.splice(index, 1);
    return;
  }
  focusScopes.pop();
}
export function getFocusScope(): string | null {
  return focusScopes.length > 0 ? focusScopes[focusScopes.length - 1] : null;
}
export function clearFocusScopes(): void { focusScopes.length = 0; }
function orderFocusables(nodes: LayoutNode[]): LayoutNode[] {
  const cfg = getFocusConfig();
  let list = nodes;
  if (cfg.order === "dom") {
    list = [...nodes].sort((a, b) => (a.tabIndex ?? 0) - (b.tabIndex ?? 0));
  } else if (cfg.order === "custom" && cfg.orderIds.length > 0) {
    const rank = new Map<string, number>();
    cfg.orderIds.forEach((id, index) => { if (!rank.has(id)) rank.set(id, index); });
    const ordered = nodes.filter(node => node.id && rank.has(node.id));
    ordered.sort((a, b) => (rank.get(a.id!) ?? 0) - (rank.get(b.id!) ?? 0));
    const rest = nodes.filter(node => !(node.id && rank.has(node.id)));
    list = [...ordered, ...rest];
  }
  return list;
}
/** Activates a node by id through its click handler (used by the a11y action bridge). */
export function activateNodeById(nodes: LayoutNode[], id: string | null | undefined): boolean {
  if (!id) return false;
  const target = findById(nodes, id);
  if (!target || target.disabled === true) return false;
  if (typeof target.onClick !== "function") return false;
  target.onClick();
  return true;
}
/** Replaces a node's value through its onSetValue handler (assistive-technology set-value actions). */
export function setNodeValueById(nodes: LayoutNode[], id: string | null | undefined, value: string): boolean {
  if (!id) return false;
  const target = findById(nodes, id);
  if (!target || target.disabled === true) return false;
  if (typeof target.onSetValue !== "function") return false;
  target.onSetValue(value);
  return true;
}
function findById(nodes: LayoutNode[], id: string | null): LayoutNode | null {
  if (!id) return null;
  for (const node of nodes) { if (node.id === id) return node; const found = findById(node.children, id); if (found) return found; }
  return null;
}
function setFocus(nodes: LayoutNode[], next: LayoutNode | null): void {
  const nextId = next?.id ?? null;
  if (focusedId === nextId) return;
  const previous = findById(nodes, focusedId);
  focusedId = nextId; previous?.onBlur?.(); next?.onFocus?.();
}
/** Moves focus to a focusable node by id; returns false when no such focusable node exists. */
export function focusNodeById(nodes: LayoutNode[], id: string | null | undefined): boolean {
  const target = findById(nodes, id ?? null);
  if (!target || !target.focusable || target.disabled === true || target.ariaHidden === true) return false;
  setFocus(nodes, target);
  return true;
}
/** Focuses the first focusable descendant of a container (modal initial focus, menu opening). */
export function focusFirstInContainer(
  nodes: LayoutNode[],
  containerId: string | null | undefined,
  options: { excludeId?: string } = {}
): boolean {
  if (!containerId) return false;
  const container = findById(nodes, containerId);
  if (!container) return false;
  const focusables = collectFocusable(container.children).filter(node => node.id !== options.excludeId);
  if (focusables.length === 0) return false;
  setFocus(nodes, focusables[0]);
  return true;
}
/** Clears focus when `id` is the focused node (or when no id is given). */
export function blurNodeById(nodes: LayoutNode[], id?: string | null): void {
  if (id && focusedId !== id) return;
  setFocus(nodes, null);
}
export function isNodeFocused(id: string | null | undefined): boolean {
  return !!id && focusedId === id;
}
export function dispatchClick(nodes: LayoutNode[], x: number, y: number): boolean {
  if (isDragging()) return false;
  const hit = findClickedNode(nodes, x, y, getScrollY());
  focusVisible = false;
  if (!hit) { setFocus(nodes, null); return false; }
  const target = hit.node;
  if (target.focusable && target.disabled !== true) setFocus(nodes, target); else setFocus(nodes, null);
  target.onMouseDown?.(x - target.x, y - hit.screenY, x, y);
  target.onClick?.(); return true;
}
/**
 * Dispatches a secondary (right) click to the innermost node with an
 * onContextMenu handler under the pointer. The local coordinates are relative
 * to that node; focus is left untouched.
 */
export function dispatchContextMenu(nodes: LayoutNode[], x: number, y: number): boolean {
  if (isDragging()) return false;
  const hit = findHitNode(nodes, x, y, getScrollY(), undefined, (node) => typeof node.onContextMenu === "function");
  if (!hit) return false;
  hit.node.onContextMenu?.(x - hit.node.x, y - hit.screenY, x, y);
  return true;
}
function findKeyboardTarget(nodes: LayoutNode[], event: HollowInputEvent): LayoutNode | null {
  for (const node of nodes) {
    if ((event.type === "keydown" && node.onKeyDown) || (event.type === "keyup" && node.onKeyUp) || (event.type === "textinput" && node.onTextInput)) return node;
    const child = findKeyboardTarget(node.children, event); if (child) return child;
  }
  return null;
}
export function dispatchKeyboard(nodes: LayoutNode[], event: HollowInputEvent): boolean {
  if (event.type === "keydown") focusVisible = true;
  if (event.type === "keydown" && event.key === "Tab") {
    const focusables = orderFocusables(collectTabScope(nodes).filter(node => (node.tabIndex ?? 0) >= 0));
    if (focusables.length) {
      const current = focusables.findIndex(node => node.id === focusedId), direction = event.shiftKey ? -1 : 1;
      let nextIndex: number;
      if (current < 0) nextIndex = direction > 0 ? 0 : focusables.length - 1;
      else {
        nextIndex = current + direction;
        if (nextIndex < 0 || nextIndex >= focusables.length) {
          if (!getFocusConfig().wrap) return true;
          nextIndex = (nextIndex + focusables.length) % focusables.length;
        }
      }
      setFocus(nodes, focusables[nextIndex]); return true;
    }
  }
  const focused = findById(nodes, focusedId);
  const handles = focused && ((event.type === "keydown" && focused.onKeyDown) || (event.type === "keyup" && focused.onKeyUp) || (event.type === "textinput" && focused.onTextInput));
  const target = focused ? (handles ? focused : null) : findKeyboardTarget(nodes, event);
  if (!target) return false;
  if (event.type === "keydown") target.onKeyDown?.(event);
  else if (event.type === "keyup") target.onKeyUp?.(event);
  else if (event.type === "textinput") target.onTextInput?.(event.text, event);
  return true;
}

export function dispatchMouseMove(nodes: LayoutNode[], x: number, y: number): void {
  const focused = findById(nodes, focusedId);
  const screenY = findScreenY(nodes, focusedId, getScrollY());
  focused?.onMouseMove?.(x - (focused?.x ?? 0), y - (screenY ?? focused?.y ?? 0), x, y);
}

export function dispatchMouseUp(nodes: LayoutNode[]): void {
  activeId = null;
  findById(nodes, focusedId)?.onMouseUp?.();
}


function isWheelTarget(node: LayoutNode): boolean {
  return node.visibility !== "hidden" && typeof node.onWheel === "function";
}

/**
 * Dispatches a wheel/trackpad scroll to the innermost node with an onWheel
 * handler under the pointer, then bubbles up the hit chain. A handler returns
 * true to consume the gesture so scroll containers and the page ignore it.
 */
export function dispatchWheelGesture(nodes: LayoutNode[], x: number, y: number, notches: number): boolean {
  const hit = findHitNode(nodes, x, y, getScrollY(), undefined, isWheelTarget);
  if (!hit) return false;
  for (let i = hit.chain.length - 1; i >= 0; i--) {
    const node = hit.chain[i];
    if (typeof node.onWheel !== "function") continue;
    if (node.onWheel(notches, x, y) === true) return true;
  }
  return false;
}

export function dispatchScrollWheel(nodes: LayoutNode[], x: number, y: number, notches: number): boolean {
  const targets: string[] = [];
  findScrollTargets(nodes,x,y,getScrollY(),undefined,targets);
  for(const id of targets) if(applyScrollDeltaToContainer(id,notches)) return true;
  return false;
}
