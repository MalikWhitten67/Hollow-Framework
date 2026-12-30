import type { LayoutNode } from "./layout";

export interface ScrollbarStyle {
  width: number;
  minThumbHeight: number;
  inset: number;
  trackColor: string;
  thumbColor: string;
  thumbHoverColor: string;
}

export const DEFAULT_SCROLLBAR_STYLE: ScrollbarStyle = {
  width: 10,
  minThumbHeight: 24,
  inset: 4,
  trackColor: "#14161d",
  thumbColor: "#3d4457",
  thumbHoverColor: "#525a72",
};

let style: ScrollbarStyle = { ...DEFAULT_SCROLLBAR_STYLE };
export function setScrollbarStyle(s: Partial<ScrollbarStyle>) {
  style = { ...DEFAULT_SCROLLBAR_STYLE, ...s };
}
export function getScrollbarStyle(): ScrollbarStyle { return style; }

let scrollY = 0;
let contentHeight = 0;
let viewportHeight = 0;
let viewportWidth = 0;

/** Records the window viewport in logical pixels (h is required, w defaults to 0/unknown). */
export function setViewport(h: number, w = 0) { viewportHeight = h; viewportWidth = w; }
export function getViewportHeight(): number { return viewportHeight; }
/** Viewport width in logical pixels; 0 when the caller did not supply one. */
export function getViewportWidth(): number { return viewportWidth; }
export function setContentHeight(h: number) { contentHeight = h; clamp(); }
export function getScrollY(): number { return scrollY; }
export function getMaxScroll(): number {
  return Math.max(0, contentHeight - viewportHeight);
}

export function applyScrollDelta(notches: number) {
  scrollY -= notches * 48;
  clamp();
}
export function setScrollY(y: number) { scrollY = y; clamp(); }

function clamp() {
  const max = getMaxScroll();
  if (scrollY > max) scrollY = max;
  if (scrollY < 0) scrollY = 0;
}

export interface ScrollbarGeometry {
  visible: boolean;
  trackX: number; trackY: number; trackW: number; trackH: number;
  thumbX: number; thumbY: number; thumbW: number; thumbH: number;
}

export function computeScrollbar(
  viewportW: number,
  viewportH: number
): ScrollbarGeometry {
  const max = getMaxScroll();
  const s = style;
  if (max <= 0 || viewportH < s.minThumbHeight + 8) {
    return { visible: false, trackX: 0, trackY: 0, trackW: 0, trackH: 0,
             thumbX: 0, thumbY: 0, thumbW: 0, thumbH: 0 };
  }
  const trackH = viewportH - s.inset * 2;
  const ratio = viewportH / contentHeight;
  const thumbH = Math.max(s.minThumbHeight, Math.round(trackH * ratio));
  const travel = Math.max(0, trackH - thumbH);
  const progress = max > 0 ? scrollY / max : 0;
  const thumbOffset = Math.round(travel * progress);
  const trackX = viewportW - s.width - s.inset;
  const trackY = s.inset;
  return {
    visible: true,
    trackX, trackY, trackW: s.width, trackH,
    thumbX: trackX, thumbY: trackY + thumbOffset,
    thumbW: s.width, thumbH,
  };
}

// Kept for compatibility; no longer used by render pipeline.
export function translateForScroll(nodes: LayoutNode[]) {
  if (scrollY === 0) return;
  for (const n of nodes) {
    n.y -= scrollY;
    translateForScroll(n.children);
  }
}

export interface ScrollContainerState {
  id: string;
  contentHeight: number;
  viewportHeight: number;
  scrollY: number;
}
const scrollContainers = new Map<string, ScrollContainerState>();

export function setScrollContainerMetrics(id: string, content: number, viewport: number): void {
  const state = scrollContainers.get(id) ?? { id, contentHeight: 0, viewportHeight: 0, scrollY: 0 };
  state.contentHeight = Math.max(0, content);
  state.viewportHeight = Math.max(0, viewport);
  state.scrollY = Math.max(0, Math.min(state.scrollY, Math.max(0, state.contentHeight - state.viewportHeight)));
  scrollContainers.set(id, state);
}
export function getScrollContainerY(id: string): number {
  return scrollContainers.get(id)?.scrollY ?? 0;
}
export function getScrollContainerMax(id: string): number {
  const state = scrollContainers.get(id);
  return state ? Math.max(0, state.contentHeight - state.viewportHeight) : 0;
}
export function applyScrollDeltaToContainer(id: string, notches: number): boolean {
  const state = scrollContainers.get(id);
  if (!state) return false;
  const previous = state.scrollY;
  state.scrollY = Math.max(0, Math.min(
    getScrollContainerMax(id),
    state.scrollY - notches * 48
  ));
  return state.scrollY !== previous;
}
export function setScrollContainerY(id: string, value: number): void {
  const state = scrollContainers.get(id);
  if (!state) return;
  state.scrollY = Math.max(0, Math.min(getScrollContainerMax(id), value));
}
export function resetScrollContainers(): void {
  scrollContainers.clear();
}


export function computeScrollContainerScrollbar(
  id: string, x: number, y: number, viewportW: number, viewportH: number, force = false
): ScrollbarGeometry {
  const state = scrollContainers.get(id);
  const max = state ? Math.max(0, state.contentHeight - state.viewportHeight) : 0;
  const s = style;
  if (!state || (max <= 0 && !force) || viewportH < s.minThumbHeight + 8) {
    return { visible:false,trackX:0,trackY:0,trackW:0,trackH:0,thumbX:0,thumbY:0,thumbW:0,thumbH:0 };
  }
  const trackH=viewportH-s.inset*2;
  const ratio=max<=0?1:Math.min(1,viewportH/state.contentHeight);
  const thumbH=Math.max(s.minThumbHeight,Math.round(trackH*ratio));
  const travel=Math.max(0,trackH-thumbH);
  const thumbOffset=Math.round(travel*state.scrollY/max);
  const trackX=x+viewportW-s.width-s.inset,trackY=y+s.inset;
  return {visible:true,trackX,trackY,trackW:s.width,trackH,thumbX:trackX,thumbY:trackY+thumbOffset,thumbW:s.width,thumbH};
}

export function retainScrollContainers(activeIds: Set<string>): void {
  for (const id of scrollContainers.keys()) if (!activeIds.has(id)) scrollContainers.delete(id);
}
