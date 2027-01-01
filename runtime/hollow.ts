import { initNative } from "./native"; import { getHollowHost, getHollowHostOrNull } from "./host";
import { render } from "./renderer";
import { createNativeRenderer } from "./native-renderer";
import { calculateLayout, getScrollContentHeight } from "./layout";
import { createPaintCommands } from "./paint";
import type { PaintCommand } from "./paint";
import { createInspectorController, setInspectorRenderTree } from "./inspector";
import {
  createDebugOverlayController,
  getComponentRenderTotal,
  recordFrame,
  reportDiagnostic,
} from "./devtools";
import { preloadImages, subscribeImages } from "./images";
import { applyTransitionsBatch, resetTransitions, setTransitionFrameScheduler } from "./transitions";
import { matchMediaQuery, setResponsiveViewport } from "./responsive";
import {
  applyLayoutMotion,
  configureMotionPreferences,
  getReducedMotion,
  resetMotion,
  rewriteReducedMotionCss,
  setMotionFrameScheduler,
  subscribeMotionPreferences,
  tickMotion,
  type MotionRect,
} from "./motion";
import { defaultTheme, resolveAccessibleTheme, themeCssVariables } from "./styling/theme";
import { createErrorOverlayCommands, describeError } from "./error-overlay";
import {
  dispatchClick, dispatchContextMenu, dispatchKeyboard, dispatchMouseMove, dispatchMouseUp, dispatchScrollWheel,
  dispatchWheelGesture,
  getActiveId, getFocusedId, getHoveredId, updateInteractionState,
} from "./events";
import { createNativeInputEvent } from "./keyboard";
import { beginRender, setRenderScheduler, commitRender, batchUpdates, flushUnmountCleanups } from "./hooks";
import { resetComponentInstances } from "./component";
import { resetHostRefs } from "./refs";
import { setMeasureFn } from "./measure";
import { getDefaultFontStack, getDefaultFontWeight } from "./fonts";
import { normalizeFontWeight } from "./layout";
import { pollTrayEvents } from "./platform";
import { registerFullscreenBackend } from "./fullscreen";
import {
  createWindowController,
  getActiveWindowId,
  getWindowBackend,
  listWindowIds,
  notifyWindowState,
  registerWindowBackend,
  releasePrimaryWindowSlot,
  selectNativeWindow,
  setActiveWindowId,
  takePrimaryWindowSlot,
  WINDOW_FLAG_FRAMELESS,
  WINDOW_FLAG_POSITIONED,
  WINDOW_FLAG_TOPMOST,
  type WindowController,
} from "./window";
import { pollLifecycleEvents } from "./lifecycle";
import { pollAppearanceEvents } from "./appearance";
import { configureAccessibility, isHighContrast, subscribeAccessibilityConfig, type AccessibilityConfig } from "./a11y-config";
import {
  announceLiveRegions,
  pollAccessibilityActions,
  pollAccessibilitySettings,
  resetAccessibilityRuntime,
  resetLiveRegions,
  setAccessibilityNative,
  syncAccessibilityTree,
  type AccessibilityNativeBridge,
} from "./accessibility";
import { auditFrameIfEnabled } from "./a11y-audit";
import { pollUrlEvents } from "./deeplinks";
import { enableFileDrop, pollFileDropEvents } from "./dnd";
import { updateCursor, cursorCode , computeCursor} from "./cursor";
import {
  setViewport,
  setContentHeight,
  applyScrollDelta,
  getScrollY,
  setScrollbarStyle,
  type ScrollbarStyle,
} from "./scroll";

import {
  handleScrollbarMouseDown,
  handleScrollbarMouseMove,
  handleNestedScrollbarMouseDown,
  handleNestedScrollbarMouseMove,
  handleMouseUp,
} from "./scroll-drag";

// High-resolution clock for frame stats; falls back to Date.now() on hosts
// without performance.now (embedded QuickJS).
function nowMs(): number {
  // Prefer the host clock so transitions and frame timings share one timebase
  // (and tests/hosts can control it); fall back to performance.now / Date.now.
  const host = getHollowHostOrNull();
  if (host && typeof host.now === "function") return host.now();
  const perf = (globalThis as { performance?: { now?: () => number } }).performance;
  return perf && typeof perf.now === "function" ? perf.now() : Date.now();
}

function countHostNodes(nodes: readonly unknown[]): number {
  let count = 0;
  for (const node of nodes) {
    if (typeof node !== "object" || node === null) continue;
    const renderNode = node as { children?: unknown[] };
    count += 1;
    if (Array.isArray(renderNode.children)) count += countHostNodes(renderNode.children);
  }
  return count;
}

export interface WindowOptions {
  width?: number;
  height?: number;
  padding?: number;
  scrollbar?: Partial<ScrollbarStyle>;
  /** CSS source strings evaluated by the native C styling engine. */
  stylesheets?: string[];
  /**
   * Enables the component and layout inspector overlay (off by default, on in
   * dev mode): press F12 to open or close it, hover to highlight a node, click
   * to pin it and show its component chain, layout rect, style, props and state.
   */
  inspector?: boolean;
  /**
   * Enables the developer debugging tools overlay (off by default, on in dev
   * mode): press F3 to toggle a non-modal HUD with frame timings, host/paint
   * counts, component render counts and recent diagnostics. Stats and
   * diagnostics are recorded regardless; see the devtools API.
   */
  devtools?: boolean;
  /** Window title (desktop window manager title bar). */
  title?: string;
  /** Initial outer top-left position in logical pixels (desktop). */
  x?: number;
  y?: number;
  /** Centers the window on the primary display after creation. */
  center?: boolean;
  /** Minimum client size in logical pixels (0 clears the bound). */
  minWidth?: number;
  minHeight?: number;
  /** Maximum client size in logical pixels (0 clears the bound). */
  maxWidth?: number;
  maxHeight?: number;
  /** Starts the window maximized. */
  maximized?: boolean;
  /** Borderless window without the native title bar frame. */
  frameless?: boolean;
  /** Keeps the window above other application windows. */
  alwaysOnTop?: boolean;
  /** Enables operating-system file drag-and-drop on this window (see onFileDrop). */
  fileDrop?: boolean;
  /**
   * Accessibility options: text scale, high contrast, focus order/ring,
   * announcements and the per-frame accessibility audit. See
   * configureAccessibility() for the same options at runtime.
   */
  accessibility?: AccessibilityConfig;
}

export interface HollowWindow extends WindowController {
  close(): void;
  requestRedraw(): void;
  /**
   * Swaps the root component of a live window (hot reload): component state
   * and host refs are dropped, the new tree renders immediately, and the
   * previous tree's effect cleanups run on commit. Scroll positions, window
   * size and native resources are kept.
   */
  reload(root: () => any): void;
  /** Paints the in-window error overlay for an error raised outside render (e.g. a failed dev rebuild). */
  reportError(error: unknown): void;
  run(): Promise<void>;
}

/** Receives launchApp() calls instead of opening a window (used by the dev runner). */
export type LaunchHandler = (root: () => any, options: WindowOptions) => Promise<HollowWindow>;

let launchHandler: LaunchHandler | null = null;

/**
 * Installs (or clears, with null) a handler that intercepts launchApp().
 * The dev runner uses this to load the app bundle itself, capture the root
 * component and options, and later hot-swap the root into the same window.
 */
export function setLaunchHandler(handler: LaunchHandler | null): void {
  launchHandler = handler;
}


const CSS_LAYOUT_PROPERTIES: Record<string, string> = {
  width:"width",height:"height","min-width":"minWidth","max-width":"maxWidth","min-height":"minHeight","max-height":"maxHeight","aspect-ratio":"aspectRatio","box-sizing":"boxSizing",padding:"padding",
  "padding-top":"paddingTop","padding-right":"paddingRight","padding-bottom":"paddingBottom","padding-left":"paddingLeft",
  margin:"margin","margin-top":"marginTop","margin-right":"marginRight","margin-bottom":"marginBottom","margin-left":"marginLeft",
  gap:"gap","row-gap":"rowGap","column-gap":"columnGap","font-size":"fontSize","font-family":"fontFamily","font-weight":"fontWeight","font-style":"fontStyle","line-height":"lineHeight","object-fit":"objectFit",
  "flex-direction":"flexDirection","flex-wrap":"flexWrap",display:"display","align-items":"alignItems","align-self":"alignSelf",
  "justify-content":"justifyContent","grid-template-columns":"gridTemplateColumns",position:"position",top:"top",right:"right",bottom:"bottom",left:"left","z-index":"zIndex",
  "text-align":"textAlign","white-space":"whiteSpace","text-overflow":"textOverflow","text-decoration":"textDecoration",
  direction:"direction",transition:"transition","transition-property":"transitionProperty","transition-duration":"transitionDuration",
  "transition-timing-function":"transitionTimingFunction","transition-delay":"transitionDelay",
  inset:"inset","inset-inline":"insetInline","inset-inline-start":"insetInlineStart","inset-inline-end":"insetInlineEnd",
  "inset-block":"insetBlock","inset-block-start":"insetBlockStart","inset-block-end":"insetBlockEnd",
  "margin-inline":"marginInline","margin-inline-start":"marginInlineStart","margin-inline-end":"marginInlineEnd",
  "margin-block":"marginBlock","margin-block-start":"marginBlockStart","margin-block-end":"marginBlockEnd",
  "padding-inline":"paddingInline","padding-inline-start":"paddingInlineStart","padding-inline-end":"paddingInlineEnd",
  "padding-block":"paddingBlock","padding-block-start":"paddingBlockStart","padding-block-end":"paddingBlockEnd",
  overflow:"overflow",visibility:"visibility",opacity:"opacity",cursor:"cursor","box-shadow":"boxShadow",
  flex:"flex","flex-grow":"flex","flex-shrink":"flexShrink","flex-basis":"flexBasis",
  color:"color",background:"background","background-color":"background","background-image":"backgroundImage","border-radius":"borderRadius",
  "border-width":"borderWidth","border-color":"borderColor",
  "border-top-width":"borderTopWidth","border-right-width":"borderRightWidth","border-bottom-width":"borderBottomWidth","border-left-width":"borderLeftWidth",
  transform:"transform","transform-origin":"transformOrigin"
};
const CSS_UNITLESS = new Set(["flex","flex-shrink","font-weight","opacity","z-index","line-height"]);

const CSS_NUMERIC = new Set(["width","height","min-width","max-width","min-height","max-height","aspect-ratio","padding","padding-top","padding-right","padding-bottom","padding-left","margin","margin-top","margin-right","margin-bottom","margin-left","gap","row-gap","column-gap","font-size","font-weight","line-height","opacity","z-index","top","right","bottom","left","flex","flex-grow","flex-shrink","flex-basis","border-radius","border-width","border-top-width","border-right-width","border-bottom-width","border-left-width",
"margin-inline-start","margin-inline-end","margin-block-start","margin-block-end",
"padding-inline-start","padding-inline-end","padding-block-start","padding-block-end",
"inset-inline-start","inset-inline-end","inset-block-start","inset-block-end"]);

function parseLinearGradient(value: string): { from: string; to: string; direction: "vertical" | "horizontal" } | undefined {
  const m = /^linear-gradient\((.+)\)$/i.exec(value.trim());
  if (!m) return undefined;
  const parts: string[] = [];
  let depth = 0, start = 0;
  const inner = m[1];
  for (let i = 0; i < inner.length; i++) {
    if (inner[i] === "(") depth++;
    else if (inner[i] === ")" && depth > 0) depth--;
    else if (inner[i] === "," && depth === 0) {
      parts.push(inner.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(inner.slice(start).trim());
  if (parts.length < 2) return undefined;
  let direction: "vertical" | "horizontal" = "vertical";
  let colorStart = 0;
  if (/^(to\s+|[\d.-]+deg)/i.test(parts[0])) {
    if (/to\s+right|to\s+left|90deg|270deg/i.test(parts[0])) direction = "horizontal";
    colorStart = 1;
  }
  if (parts.length - colorStart < 2) return undefined;
  const cleanColor = (token: string) => token.replace(/\s+\d+%$/, "").trim();
  return { from: cleanColor(parts[colorStart]), to: cleanColor(parts[parts.length - 1]), direction };
}
const HTML_ATTRIBUTE_KEYS = new Set([
  "type","name","value","disabled","checked","selected","required","readOnly","multiple",
  "placeholder","title","role","href","src","alt","target","rel","download","draggable",
  "contentEditable","spellCheck","tabIndex","accept","action","method","autoComplete",
  "min","max","step","rows","cols","wrap","htmlFor","for","form","pattern","minLength",
  "maxLength","inputMode","dir","lang","hidden","open","autofocus","autoFocus",
]);
function isHtmlAttribute(key:string):boolean {
  return key.startsWith("data-")||key.startsWith("aria-")||HTML_ATTRIBUTE_KEYS.has(key);
}
function serializeInlineStyle(props: Record<string, unknown>): string {
  const style = { ...props, ...((props.style ?? {}) as Record<string, unknown>) };
  const declarations: string[] = [];
  for (const [key,value] of Object.entries(style)) {
    if (key==="style"||key==="class"||key==="className"||key==="id"||key.startsWith("on")||key.startsWith("__")||isHtmlAttribute(key)||value===undefined||value===null) continue;
    const property=key.replace(/[A-Z]/g,c=>"-"+c.toLowerCase());
    const text=typeof value==="number"?(CSS_UNITLESS.has(property)?String(value):String(value)+"px"):(typeof value==="string"||typeof value==="boolean"?String(value):"");
    if(text) declarations.push(property+":"+text);
  }
  return declarations.join(";");
}
let cssCacheNative: Awaited<ReturnType<typeof initNative>> | null = null;
let cssCacheKey = "";

const DEFAULT_ROOT_CSS_VARIABLES = themeCssVariables(defaultTheme);

interface InheritedTextStyle {
  direction?: "rtl" | "ltr";
  whiteSpace?: string;
  textAlign?: string;
  fontFamily?: string;
  fontWeight?: number;
}

/** Parses a numeric style value (number or "<n>px" / bare number string). */
function cssLengthNumber(value: unknown): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value !== "string") return undefined;
  const match = /^(-?(?:\d+\.?\d*|\.\d+))(?:px)?$/.exec(value.trim());
  if (!match) return undefined;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/** Parses a 1-4 value box shorthand in top/right/bottom/left order. */
function parseBoxShorthand(value: unknown): Array<number | undefined> | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? [value, value, value, value] : null;
  }
  if (typeof value !== "string") return null;
  const tokens = value.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0 || tokens.length > 4) return null;
  const values = tokens.map(cssLengthNumber);
  const [a, b, c, d] = values;
  if (tokens.length === 1) return [a, a, a, a];
  if (tokens.length === 2) return [a, b, a, b];
  if (tokens.length === 3) return [a, b, c, b];
  return [a, b, c, d];
}

/** Resolves a 1-2 value inline/block shorthand onto its start/end physical keys. */
function applyAxisShorthand(
  style: Record<string, unknown>,
  shorthandKey: string,
  startKey: string,
  endKey: string,
  inlineKeys: Set<string>
): void {
  const raw = style[shorthandKey];
  if (raw === undefined) return;
  let start: number | undefined;
  let end: number | undefined;
  if (typeof raw === "string") {
    const tokens = raw.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 1) start = end = cssLengthNumber(tokens[0]);
    else if (tokens.length === 2) { start = cssLengthNumber(tokens[0]); end = cssLengthNumber(tokens[1]); }
  } else {
    start = end = cssLengthNumber(raw);
  }
  // An explicit inline physical side beats a logical declaration coming from
  // a stylesheet rule; inline logical declarations still override everything.
  const shorthandInline = inlineKeys.has(shorthandKey);
  if (start !== undefined && (shorthandInline || !inlineKeys.has(startKey))) style[startKey] = start;
  if (end !== undefined && (shorthandInline || !inlineKeys.has(endKey))) style[endKey] = end;
}

/**
 * Resolves CSS logical inset/margin/padding properties into the physical
 * left/right/top/bottom keys layout reads. Physical longhands are applied
 * first, then inline/block shorthands, then logical longhands, so the more
 * specific logical declaration wins. In RTL the inline-start side is the
 * right edge (and inline-end the left).
 */
export function resolveLogicalBoxStyle(style: Record<string, unknown>, direction: "ltr" | "rtl", inlineKeys: Set<string>): void {
  const rtl = direction === "rtl";
  const setPhysical = (logicalKey: string | null, physicalKey: string, value: number | undefined) => {
    if (value === undefined) return;
    if (logicalKey !== null && inlineKeys.has(physicalKey) && !inlineKeys.has(logicalKey)) return;
    style[physicalKey] = value;
  };
  if (style.inset !== undefined) {
    const box = parseBoxShorthand(style.inset);
    if (box) {
      const sides = ["top", "right", "bottom", "left"];
      for (let index = 0; index < 4; index++) setPhysical("inset", sides[index], box[index]);
    }
  }
  applyAxisShorthand(style, "marginInline", rtl ? "marginRight" : "marginLeft", rtl ? "marginLeft" : "marginRight", inlineKeys);
  applyAxisShorthand(style, "marginBlock", "marginTop", "marginBottom", inlineKeys);
  applyAxisShorthand(style, "paddingInline", rtl ? "paddingRight" : "paddingLeft", rtl ? "paddingLeft" : "paddingRight", inlineKeys);
  applyAxisShorthand(style, "paddingBlock", "paddingTop", "paddingBottom", inlineKeys);
  applyAxisShorthand(style, "insetInline", rtl ? "right" : "left", rtl ? "left" : "right", inlineKeys);
  applyAxisShorthand(style, "insetBlock", "top", "bottom", inlineKeys);

  const inlinePairs: Array<[string, string, string]> = [
    ["marginInlineStart", "marginLeft", "marginRight"],
    ["marginInlineEnd", "marginRight", "marginLeft"],
    ["paddingInlineStart", "paddingLeft", "paddingRight"],
    ["paddingInlineEnd", "paddingRight", "paddingLeft"],
    ["insetInlineStart", "left", "right"],
    ["insetInlineEnd", "right", "left"],
  ];
  for (const [logical, ltrPhysical, rtlPhysical] of inlinePairs) {
    setPhysical(logical, rtl ? rtlPhysical : ltrPhysical, cssLengthNumber(style[logical]));
  }
  const blockPairs: Array<[string, string]> = [
    ["marginBlockStart", "marginTop"],
    ["marginBlockEnd", "marginBottom"],
    ["paddingBlockStart", "paddingTop"],
    ["paddingBlockEnd", "paddingBottom"],
    ["insetBlockStart", "top"],
    ["insetBlockEnd", "bottom"],
  ];
  for (const [logical, physical] of blockPairs) {
    setPhysical(logical, physical, cssLengthNumber(style[logical]));
  }
}

/** Inline style text for a node, seeding default theme variables on the root. */
export function serializeNodeInlineStyle(props: Record<string, unknown>, isRoot: boolean): string {
  if (!isRoot) return serializeInlineStyle(props);
  const own = new Set<string>([
    ...Object.keys(props),
    ...Object.keys((props.style ?? {}) as Record<string, unknown>),
  ]);
  const declarations: string[] = [];
  // High contrast swaps the seeded default tokens for the high-contrast
  // palette; a ThemeProvider inside the app still wins through its own vars.
  const rootVars = isHighContrast()
    ? themeCssVariables(resolveAccessibleTheme(defaultTheme))
    : DEFAULT_ROOT_CSS_VARIABLES;
  for (const [name, value] of Object.entries(rootVars)) {
    if (!own.has(name)) declarations.push(name + ":" + value);
  }
  const inline = serializeInlineStyle(props);
  if (inline) declarations.push(inline);
  return declarations.join(";");
}
export function applyNativeCss(native: Awaited<ReturnType<typeof initNative>>, tree: ReturnType<typeof render>, stylesheets: string[], viewportWidth: number, viewportHeight: number): void {
  const flat: {node:(typeof tree)[number];parent:number}[]=[];
  const visit=(nodes:typeof tree,parent:number)=>{
    for(const node of nodes){
      const index=flat.length; flat.push({node,parent});
      visit(node.children.filter((child):child is (typeof tree)[number]=>typeof child==="object"&&child!==null),index);
    }
  };
  visit(tree,-1);
  // prefers-reduced-motion media blocks are rewritten against the live
  // preference before reaching the C engine (which has no OS preference feed).
  const reducedMotion = getReducedMotion();
  const cacheKey=JSON.stringify([stylesheets,viewportWidth,viewportHeight,reducedMotion,isHighContrast()]);
  if(cssCacheNative!==native||cssCacheKey!==cacheKey){
    native.hollow_css_clear_stylesheets();
    native.hollow_css_set_viewport(viewportWidth,viewportHeight);
    const rewriteQuery=(query:string)=>matchMediaQuery(query,{width:viewportWidth,height:viewportHeight});
    for(const stylesheet of stylesheets){
      const rewritten=rewriteReducedMotionCss(stylesheet,rewriteQuery);
      native.hollow_css_add_stylesheet(rewritten);
    }
    cssCacheNative=native;cssCacheKey=cacheKey;
  }else native.hollow_css_set_viewport(viewportWidth,viewportHeight);
  native.hollow_css_reset_tree();
  if(!native.hollow_css_begin_tree(flat.length)) return;
  for(let i=0;i<flat.length;i++){
    const {node,parent}=flat[i]; const props=node.props??{};
    const nodeId = typeof props.id==="string"?props.id:"";
    native.hollow_css_set_node(i,parent,String(node.type),nodeId,String(props.className??props.class??""),serializeNodeInlineStyle(props, parent < 0));
    const hasText=node.children.some(child=>typeof child==="string"&&child.length>0)||(typeof props.text==="string"&&props.text.length>0);
    native.hollow_css_set_text_content(i,hasText?1:0);
    if (nodeId) {
      if (nodeId === getHoveredId()) native.hollow_css_set_attribute(i,"data-hollow-hover","true");
      if (nodeId === getActiveId()) native.hollow_css_set_attribute(i,"data-hollow-active","true");
      if (nodeId === getFocusedId()) native.hollow_css_set_attribute(i,"data-hollow-focus","true");
    }
    for(const [name,value] of Object.entries(props)){
      if(!isHtmlAttribute(name))continue;
      const attributeName=name==="htmlFor"?"for":name;
      if(typeof value==="string"||typeof value==="number")native.hollow_css_set_attribute(i,attributeName,String(value));
      else if(value===true)native.hollow_css_set_attribute(i,attributeName,"");
    }
  }
  if(!native.hollow_css_compute()) return;
  const inheritedStyles: InheritedTextStyle[] = new Array(flat.length);
  const targetStyles: Array<Record<string, unknown>> = new Array(flat.length);
  for(let i=0;i<flat.length;i++){
    const node=flat[i].node; const rawInline = (node.props.style??{}) as Record<string,unknown>;
    const style={...rawInline};
    const inlineKeys = new Set<string>(Object.keys(rawInline));
    const parentInherited: InheritedTextStyle = flat[i].parent >= 0 ? inheritedStyles[flat[i].parent] : {};
    let hasFlexGrow=false,hasFlexBasis=false;
    const computed = native.hollow_css_get_applied_style(i);
    if(computed.length>0){
      for(const line of computed.split("\n")){
        const separator=line.indexOf("="); if(separator<1)continue;
        const property=line.slice(0,separator); const key=CSS_LAYOUT_PROPERTIES[property];
        if(property==="flex-grow")hasFlexGrow=true;
        if(property==="flex-basis")hasFlexBasis=true;
        if(!key)continue;
        const value=line.slice(separator+1).trim();
        if(CSS_NUMERIC.has(property)){const match=/^(-?(?:\d+\.?\d*|\.\d+))(?:px)?$/.exec(value);if(match)style[key]=Number(match[1]);else if(property==="flex-basis"&&(value==="auto"||value==="content"))style[key]=value;}
        else if((property==="background"||property==="background-image")&&value.startsWith("linear-gradient(")){const grad=parseLinearGradient(value);if(grad)style.backgroundGradient=grad;}
        else style[key]=value;
      }
    }
    if(hasFlexGrow&&!hasFlexBasis)style.flexBasis="auto";

    // Direction, white-space and text-align inherit through the tree. The C
    // engine does not echo inherited values whose origin is an inline style,
    // so mirror the cascade here and write effective values only when the node
    // or one of its ancestors actually declared them.
    const ownDirection = style.direction === "rtl" ? "rtl" : style.direction === "ltr" ? "ltr" : undefined;
    const direction = ownDirection ?? parentInherited.direction ?? "ltr";
    if (ownDirection) style.direction = ownDirection;
    resolveLogicalBoxStyle(style, direction, inlineKeys);

    const ownWhiteSpace = typeof style.whiteSpace === "string" && style.whiteSpace ? style.whiteSpace : undefined;
    const whiteSpace = ownWhiteSpace ?? parentInherited.whiteSpace;
    if (whiteSpace !== undefined) style.whiteSpace = whiteSpace;
    const ownTextAlign = typeof style.textAlign === "string" && style.textAlign ? style.textAlign : undefined;
    const textAlign = ownTextAlign ?? parentInherited.textAlign;
    if (textAlign !== undefined) style.textAlign = textAlign;
    const ownFontFamily = typeof style.fontFamily === "string" && style.fontFamily.trim()
      ? style.fontFamily.trim()
      : undefined;
    const fontFamily = ownFontFamily ?? parentInherited.fontFamily;
    if (fontFamily !== undefined) style.fontFamily = fontFamily;
    const ownFontWeight = normalizeFontWeight(style.fontWeight);
    const fontWeight = ownFontWeight ?? parentInherited.fontWeight;
    if (fontWeight !== undefined) style.fontWeight = fontWeight;
    inheritedStyles[i] = {
      direction: ownDirection ?? parentInherited.direction,
      whiteSpace,
      textAlign,
      fontFamily,
      fontWeight,
    };
    targetStyles[i] = style;
  }

  // CSS transitions interpolate changed properties against each node's
  // previously rendered values before the styles reach layout.
  const animatedStyles = applyTransitionsBatch(
    flat.map((entry, i) => ({
      key: typeof entry.node.props?.__hollowPath === "string" ? entry.node.props.__hollowPath : "",
      style: targetStyles[i],
    })),
    nowMs()
  );
  for(let i=0;i<flat.length;i++){
    const node=flat[i].node;
    node.props={...node.props,style:animatedStyles[i]};
  }
}

export async function createWindow(
  root: () => any,
  opts: WindowOptions = {}
): Promise<HollowWindow> {
  const native = await initNative();
  const host = getHollowHost();
  // Host/system motion preferences (environment on the Bun host, bridge fields
  // on QuickJS); explicit setReducedMotion()/setAnimationScale() overrides win.
  configureMotionPreferences({
    reducedMotion: host.reducedMotion ?? false,
    animationScale: host.animationScale ?? 1,
  });

  // Accessibility: apply the app's options, then expose the native OS queries,
  // tree provider, announcement channel and action queue to the runtime.
  if (opts.accessibility) configureAccessibility(opts.accessibility);
  const accessibilityBridge: AccessibilityNativeBridge = {
    setTree(encoded) {
      const fn = (native as { hollow_a11y_set_tree?: (tree: string) => number }).hollow_a11y_set_tree;
      if (typeof fn === "function") fn(encoded);
    },
    announce(text, priority) {
      const fn = (native as { hollow_a11y_announce?: (text: string, priority: number) => number }).hollow_a11y_announce;
      if (typeof fn === "function") fn(text, priority === "assertive" ? 1 : 0);
    },
    pollAction() {
      const fn = (native as { hollow_a11y_poll_action?: () => string | null }).hollow_a11y_poll_action;
      if (typeof fn !== "function") return null;
      const action = fn();
      return typeof action === "string" && action.length > 0 ? action : null;
    },
    getTextScale() {
      const fn = (native as { hollow_get_text_scale?: () => number }).hollow_get_text_scale;
      return typeof fn === "function" ? fn() : undefined;
    },
    getHighContrast() {
      const fn = (native as { hollow_get_high_contrast?: () => number }).hollow_get_high_contrast;
      return typeof fn === "function" ? Boolean(fn()) : undefined;
    },
  };
  setAccessibilityNative(accessibilityBridge);
  resetAccessibilityRuntime();
  resetLiveRegions();
  pollAccessibilitySettings(accessibilityBridge);

  // Measurement needs the same family stack/weight the painter uses. Passing
  // undefined keeps the app-level default family stack set via
  // setDefaultFontFamily().
  setMeasureFn((text, fontSize, fontFamily, fontWeight) => {
    native.hollow_set_font_family(
      fontFamily ?? getDefaultFontStack(),
      fontWeight ?? getDefaultFontWeight()
    );
    return native.hollow_measure_text(text, fontSize);
  });

  if (opts.scrollbar) setScrollbarStyle(opts.scrollbar);

  const renderer = createNativeRenderer(native);
  // Optional dev overlay: F12 toggles the component + layout inspector.
  const inspector = opts.inspector ? createInspectorController() : null;
  // Optional debug HUD: F3 toggles frame timings, component counts and diagnostics.
  const debugOverlay = opts.devtools ? createDebugOverlayController() : null;

  const windowWidth = opts.width ?? 900;
  const windowHeight = opts.height ?? 600;

  // Reset per-native window state (needed when a host swaps native libraries/tests).
  if (getWindowBackend() !== native) registerWindowBackend(native);
  let created = 0;
  let windowId = 0;
  const primary = takePrimaryWindowSlot();
  if (primary) {
    created = native.hollow_create_window(windowWidth, windowHeight);
    if (created > 0) {
      windowId = typeof native.hollow_window_get_id === "function" ? (native.hollow_window_get_id() || 0) : 0;
      if (windowId <= 0) windowId = 1;
    }
  } else {
    let flags = 0;
    if (opts.frameless) flags |= WINDOW_FLAG_FRAMELESS;
    if (opts.alwaysOnTop) flags |= WINDOW_FLAG_TOPMOST;
    if (opts.x !== undefined || opts.y !== undefined) flags |= WINDOW_FLAG_POSITIONED;
    created = native.hollow_create_window_ex?.(
      windowWidth,
      windowHeight,
      opts.title ?? "",
      Math.round(opts.x ?? 0),
      Math.round(opts.y ?? 0),
      flags
    ) ?? 0;
    if (created > 0) windowId = created;
  }
  if (!created) {
    releasePrimaryWindowSlot();
    throw new Error("Failed to create Hollow window");
  }
  registerWindowBackend(native);
  setActiveWindowId(windowId);
  selectNativeWindow(native, windowId);
  const controller = createWindowController(native, windowId);
  if (opts.title !== undefined) controller.setTitle(opts.title);
  if (opts.center) controller.center();
  if (opts.maxWidth !== undefined || opts.maxHeight !== undefined) {
    controller.setMaxSize(Math.max(0, Math.round(opts.maxWidth ?? 0)), Math.max(0, Math.round(opts.maxHeight ?? 0)));
  }
  if (opts.minWidth !== undefined || opts.minHeight !== undefined) {
    controller.setMinSize(Math.max(0, Math.round(opts.minWidth ?? 0)), Math.max(0, Math.round(opts.minHeight ?? 0)));
  }
  if (opts.maximized) controller.maximize();
  if (opts.fileDrop) enableFileDrop(native, true);
  // Fullscreen state is shared with components through runtime/fullscreen.ts.
  registerFullscreenBackend(native);

  const padding = opts.padding ?? 40;
  const wBuf = new Int32Array(1);
  const hBuf = new Int32Array(1);
  

 function getClientSize(): [number, number] {
  return [
    native.hollow_get_client_width(),
    native.hollow_get_client_height()
  ];
}
  let currentRoot = root;
  let layout: ReturnType<typeof calculateLayout> = [];
  let scheduled = false;
  let cursorDirty = true;
  let lastActivityAt = host.now();
  let lastErrorSignature = "";

  // Paints the error overlay (and logs the error once per distinct failure).
  // Every render path below is wrapped so a throwing component, handler or
  // effect shows the overlay instead of leaving a blank or frozen window; the
  // overlay disappears as soon as a later render succeeds.
  function showError(error: unknown) {
    // A render that threw outside an ErrorBoundary has already queued its
    // unmounted instances; run their effect cleanups even though no commit
    // follows. A cleanup failure is reported but never hides the original error.
    try {
      flushUnmountCleanups();
    } catch (cleanupError) {
      const cleanupDetails = describeError(cleanupError);
      reportDiagnostic("error", "runtime", "Effect cleanup failed: " + cleanupDetails.message);
      host.log?.("[Hollow] Effect cleanup error: " + cleanupDetails.message);
    }
    const details = describeError(error);
    const signature = details.message + "\n" + details.stack;
    if (signature !== lastErrorSignature) {
      lastErrorSignature = signature;
      reportDiagnostic("error", "runtime", details.message);
      host.log?.("[Hollow] Render error: " + signature);
      try { console.error("[Hollow] Render error:", error); } catch { /* no console on some hosts */ }
    }
    try {
      const [cw, ch] = getClientSize();
      // The previous layout belongs to the failed frame; do not hit-test it.
      layout = [];
      setInspectorRenderTree(null);
      setViewport(ch, cw);
      setContentHeight(0);
      selectNativeWindow(native, windowId);
      renderer.render(createErrorOverlayCommands(error, cw, ch), cw, ch);
      native.hollow_poll_events();
    } catch {
      // Window already gone or not created yet; the error is logged above.
    }
  }

  function runSafely(action: () => void) {
    try {
      batchUpdates(action);
    } catch (error) {
      showError(error);
    }
  }

  // Frame paint commands plus the inspector overlay when it is open.
  function buildFrameCommands(cw: number, ch: number): PaintCommand[] {
    const commands = createPaintCommands(layout, cw, ch, getScrollY());
    if (inspector?.enabled) {
      for (const command of inspector.paint(cw, ch)) commands.push(command);
    }
    if (debugOverlay?.enabled) {
      for (const command of debugOverlay.paint(cw, ch)) commands.push(command);
    }
    return commands;
  }

  function renderFrame() {
    const frameStart = nowMs();
    const rendersBefore = getComponentRenderTotal();
    // Native paint commands and queries belong to the selected window.
    selectNativeWindow(native, windowId);
    // Publish the viewport before rendering so components can size fixed
    // fullscreen surfaces to the current window in the same frame.
    const [cw, ch] = getClientSize();
    setViewport(ch, cw);
    // Publish the viewport to useViewport()/useMediaQuery() before rendering so
    // responsive components render against the new size in the same frame.
    setResponsiveViewport(cw, ch);
    beginRender();

    const tree = render({
      type: currentRoot,
      props: {},
      key: null,
    });

    // Size the root to the native client rectangle, excluding title-bar chrome.
    if (tree.length === 1) {
      const rootStyle = (tree[0].props.style ?? {}) as Record<string, unknown>;
      tree[0].props = {
        ...tree[0].props,
        style: { ...rootStyle, height: Math.max(0, ch - padding * 2) },
      };
    }

    applyNativeCss(native, tree, opts.stylesheets ?? [], cw, ch);

    preloadImages(tree, scheduleRender);

    const contentWidth = Math.max(0, cw - padding * 2);

    // The viewport size is already published for this frame; floating layers
    // such as picker popups flip/clamp against it during layout.
    const layoutStart = nowMs();

    layout = calculateLayout(
      tree,
      contentWidth,
      padding,
      padding
    );

    // The root is pinned to the window height; size the window scrollbar to
    // the overflowing page content so tall pages can scroll instead of being
    // cut off at the window bottom.
    const contentHeight = getScrollContentHeight(layout);
    setContentHeight(contentHeight);

    // FLIP pass for <Motion layout>: compare registered nodes with the new
    // layout and start paint-stage offset animations BEFORE painting, so no
    // frame is ever shown at the wrong position.
    const motionRects = new Map<string, MotionRect>();
    const collectMotionRects = (items: ReturnType<typeof calculateLayout>) => {
      for (const item of items) {
        if (item.path) motionRects.set(item.path, { x: item.x, y: item.y, width: item.width, height: item.height });
        if (item.children.length > 0) collectMotionRects(item.children);
      }
    };
    collectMotionRects(layout);
    applyLayoutMotion(motionRects);

    // Accessibility: publish the semantic tree to the native provider, drain
    // assistive-technology actions (focus/invoke/…), announce changed live
    // regions and optionally run the per-frame audit. Failures here must
    // never stop the frame from painting, so each step is isolated.
    if (!closed) {
      try { syncAccessibilityTree(layout); } catch { /* non-fatal */ }
      try {
        if (pollAccessibilityActions(layout).length > 0) scheduleRender();
      } catch { /* non-fatal */ }
      try { announceLiveRegions(layout); } catch { /* non-fatal */ }
      try { auditFrameIfEnabled(layout); } catch { /* non-fatal */ }
    }

    const paintStart = nowMs();

    const commands = buildFrameCommands(cw, ch);
    renderer.render(commands, cw, ch);
    native.hollow_poll_events();
    const frameEnd = nowMs();

    // Frame stats for the debug HUD and getDevToolsStats().
    recordFrame({
      renderMs: layoutStart - frameStart,
      layoutMs: paintStart - layoutStart,
      paintMs: frameEnd - paintStart,
      totalMs: frameEnd - frameStart,
      paintCommands: commands.length,
      hostNodes: countHostNodes(tree),
      componentRenders: getComponentRenderTotal() - rendersBefore,
    });

    // Run effects only after the new frame is submitted.
    commitRender();
  }

  function renderApp() {
    scheduled = false;
    cursorDirty = true;
    lastActivityAt = host.now();

    try {
      renderFrame();
      lastErrorSignature = "";
    } catch (error) {
      showError(error);
    }
  }

  function repaintOnly() {
    selectNativeWindow(native, windowId);
    const [cw, ch] = getClientSize();
    renderer.render(buildFrameCommands(cw, ch), cw, ch);
    native.hollow_poll_events();
  }

  function scheduleRender() {
    if (scheduled) return;
    scheduled = true;
    host.queueMicrotask(renderApp);
  }

  setRenderScheduler(scheduleRender);
  // Image load/error/invalidation events repaint the window.
  const unsubscribeImages = subscribeImages(scheduleRender);

  let closed = false;
  // CSS transitions request their next animation frame on the host timer so
  // they render at ~60fps without spinning the microtask render loop.
  let transitionFrameTimer: ReturnType<typeof host.setTimeout> | null = null;
  setTransitionFrameScheduler(() => {
    if (transitionFrameTimer !== null || closed) return;
    transitionFrameTimer = host.setTimeout(() => {
      transitionFrameTimer = null;
      if (!closed) scheduleRender();
    }, 16);
  });
  // Paint-stage motion (<Motion>, gesture tweens, FLIP layout offsets) only
  // rebuilds paint commands: no component re-render and no layout pass.
  let motionFrameTimer: ReturnType<typeof host.setTimeout> | null = null;
  setMotionFrameScheduler(() => {
    if (motionFrameTimer !== null || closed) return;
    motionFrameTimer = host.setTimeout(() => {
      motionFrameTimer = null;
      if (closed) return;
      try {
        tickMotion();
        repaintOnly();
      } catch (error) {
        showError(error);
      }
    }, 16);
  });
  // Preference/scale changes re-render so media queries and motion hooks update.
  const unsubscribeMotionPreferences = subscribeMotionPreferences(() => {
    if (!closed) scheduleRender();
  });
  // Text scale / high contrast / focus config changes re-render the window.
  const unsubscribeAccessibilityConfig = subscribeAccessibilityConfig(() => {
    if (!closed) scheduleRender();
  });
  resetTransitions();
  resetMotion();
  renderApp();

  let wasMouseDown = false;
  const refreshHz = native.hollow_get_refresh_rate?.() ?? 60;
  const activeTickMs = Math.max(4, Math.floor(1000 / Math.max(120, refreshHz)));

  function cleanupRuntime() {
    if (transitionFrameTimer !== null) {
      host.clearTimeout(transitionFrameTimer);
      transitionFrameTimer = null;
    }
    if (motionFrameTimer !== null) {
      host.clearTimeout(motionFrameTimer);
      motionFrameTimer = null;
    }
    setTransitionFrameScheduler(null);
    setMotionFrameScheduler(null);
    unsubscribeImages();
    unsubscribeMotionPreferences();
    unsubscribeAccessibilityConfig();
    resetTransitions();
    resetMotion();
  }

  // Drops this window from the native list; the last window resets shared state.
  function handleWindowRemoved() {
    const remaining = listWindowIds().filter((id) => id !== windowId);
    if (remaining.length === 0) {
      setActiveWindowId(0);
      registerWindowBackend(null);
      registerFullscreenBackend(null);
      setAccessibilityNative(null);
      resetAccessibilityRuntime();
      resetLiveRegions();
      return;
    }
    let nextActive = getActiveWindowId();
    if (!nextActive || nextActive === windowId) nextActive = remaining[0];
    setActiveWindowId(nextActive);
    if (getWindowBackend()) {
      selectNativeWindow(native, nextActive);
      registerFullscreenBackend(native);
    }
  }

  const win: HollowWindow = {
    ...controller,
    close() {
      if (closed) return;
      closed = true;
      cleanupRuntime();
      selectNativeWindow(native, windowId);
      native.hollow_close_window();
      handleWindowRemoved();
    },
    requestRedraw() {
      selectNativeWindow(native, windowId);
      native.hollow_request_redraw();
    },
    reload(nextRoot: () => any) {
      if (closed) return;
      currentRoot = nextRoot;
      // Fresh instances and host refs: edited components start from their
      // initial state, and stale handles never point at the previous tree.
      resetComponentInstances();
      resetHostRefs();
      inspector?.reset();
      resetTransitions();
      resetMotion();
      cursorDirty = true;
      renderApp();
      selectNativeWindow(native, windowId);
      native.hollow_request_redraw();
    },
    reportError(error: unknown) {
      if (closed) return;
      showError(error);
    },
    run() {
      return new Promise<void>((resolve) => {
        if (closed) return resolve();

         const tick = () => {
  if (closed) return resolve();

  selectNativeWindow(native, windowId);
  const alive = native.hollow_poll_events();
  const activeBefore = getActiveWindowId();
  runSafely(() => {
    pollLifecycleEvents(native);
    pollFileDropEvents(native);
    pollUrlEvents(native);
    pollAppearanceEvents(native);
    pollAccessibilitySettings(accessibilityBridge);
  });
  if (getActiveWindowId() !== activeBefore) {
    // Focus moved to another window: refresh the shared fullscreen state for it.
    selectNativeWindow(native, getActiveWindowId());
    registerFullscreenBackend(native);
    selectNativeWindow(native, windowId);
  }
  if (!alive) {
    closed = true;
    cleanupRuntime();
    handleWindowRemoved();
    return resolve();
  }

  runSafely(() => pollTrayEvents(native));

  let needsRepaint = false;
  let hadActivity = false;

  // Drain the native queue so fast key repeats never leave stale input behind.
  while (native.hollow_has_key_event()) {
    hadActivity = true;
    const type = native.hollow_get_key_event_type();
    const keyCode = native.hollow_get_key_event_key_code();
    const modifiers = native.hollow_get_key_event_modifiers();
    const repeat = native.hollow_get_key_event_repeat();
    const codePoint = native.hollow_get_key_event_codepoint();

    native.hollow_pop_key_event();

    const event = createNativeInputEvent(
      type, keyCode, modifiers, repeat, codePoint
    );

    if (event) {
      runSafely(() => {
        if (inspector) {
          const wasEnabled = inspector.enabled;
          if (inspector.handleKey(event)) {
            if (inspector.enabled !== wasEnabled) {
              needsRepaint = true;
              cursorDirty = true;
            }
            return;
          }
        }
        if (debugOverlay) {
          const wasEnabled = debugOverlay.enabled;
          if (debugOverlay.handleKey(event)) {
            if (debugOverlay.enabled !== wasEnabled) {
              needsRepaint = true;
              cursorDirty = true;
            }
            return;
          }
        }
        dispatchKeyboard(layout, event);
      });
    }
  }

  const mouseMoved = native.hollow_has_mouse_move();
  const mouseDown = native.hollow_is_mouse_down();
  const hasClick = native.hollow_has_click();
  const hasRightClick = typeof native.hollow_has_right_click === "function" && native.hollow_has_right_click();
  const hasScroll = native.hollow_has_scroll();
  const resized = native.hollow_consume_resized();

  if (mouseMoved || hasClick || hasRightClick || hasScroll || resized || (!mouseDown && wasMouseDown)) {
    hadActivity = true;
  }

  const [cw, ch] = (mouseMoved || hasClick || hasRightClick || hasScroll || cursorDirty || (!mouseDown && wasMouseDown))
    ? getClientSize()
    : [0, 0];

  if (mouseMoved) {
    const mx = native.hollow_get_mouse_x();
    const my = native.hollow_get_mouse_y();
    native.hollow_clear_mouse_move();
    cursorDirty = true;

    runSafely(() => {
      if (inspector?.enabled) {
        if (inspector.handleMouseMove(mx, my, cw, ch)) needsRepaint = true;
        return;
      }
      if (handleNestedScrollbarMouseMove(my) || handleScrollbarMouseMove(my, ch)) needsRepaint = true;
      if (mouseDown) dispatchMouseMove(layout, mx, my);
      // Track hover unconditionally: CSS :hover attributes, hover styling and
      // onMouseEnter/onMouseLeave components (tooltips) all depend on it.
      if (updateInteractionState(layout, mx, my, mouseDown !== 0)) {
        scheduleRender();
      }
    });
  }

  if (!mouseDown && wasMouseDown) {
    runSafely(() => {
      handleMouseUp();
      if (!inspector?.enabled) dispatchMouseUp(layout);
    });
    wasMouseDown = false;
    needsRepaint = true;
    cursorDirty = true;
  } else if (mouseDown) {
    wasMouseDown = true;
  }

  if (hasClick) {
    const x = native.hollow_get_click_x();
    const y = native.hollow_get_click_y();

    native.hollow_clear_click();
    cursorDirty = true;
    runSafely(() => {
      if (inspector?.enabled) {
        if (inspector.handleClick(x, y, cw, ch)) needsRepaint = true;
        return;
      }
      if (handleNestedScrollbarMouseDown(layout, x, y) || handleScrollbarMouseDown(x, y, cw, ch)) {
        needsRepaint = true;
      } else {
        dispatchClick(layout, x, y);
      }
    });
  }

if (hasRightClick) {
    const x = native.hollow_get_right_click_x();
    const y = native.hollow_get_right_click_y();

    native.hollow_clear_right_click();
    cursorDirty = true;
    runSafely(() => {
      if (inspector?.enabled) return;
      dispatchContextMenu(layout, x, y);
    });
  }

if (hasScroll) {
  const delta = native.hollow_get_scroll_delta();
  const mouseX = native.hollow_get_mouse_x();
  const mouseY = native.hollow_get_mouse_y();
  if (!inspector?.enabled) {
    runSafely(() => {
      if (!dispatchWheelGesture(layout, mouseX, mouseY, delta) && !dispatchScrollWheel(layout, mouseX, mouseY, delta)) applyScrollDelta(delta);
      scheduleRender();
      repaintOnly();
    });
  }
  cursorDirty = true;
}
  if (resized) {
    notifyWindowState();
    scheduleRender();
    needsRepaint = false;
  }

  // Submit at most one repaint per event-loop tick.
  if (needsRepaint) {
    runSafely(repaintOnly);
  }
  if (cursorDirty) {
    cursorDirty = false;
    const mx = native.hollow_get_mouse_x();
    const my = native.hollow_get_mouse_y();
    runSafely(() => {
      if (inspector?.enabled) {
        // Keep the app cursor cache in sync so closing the inspector restores it.
        if (updateCursor([], mx, my, 0, 0)) native.hollow_set_cursor(cursorCode("default"));
        return;
      }
      if (updateCursor(layout, mx, my, cw, ch)) {
        native.hollow_set_cursor(cursorCode(computeCursor(layout, mx, my, cw, ch)));
      }
    });
  }
  const now = host.now();
  if (hadActivity) lastActivityAt = now;
  host.setTimeout(tick, now - lastActivityAt < 250 ? activeTickMs : 33);
};
 

        tick();
      });
    },
  };

  return win;
}
 
/**
 * Creates an additional window and starts its event loop (multi-window apps
 * call this for every extra window; each window keeps its own component tree
 * and state). Returns the HollowWindow handle with its native window id.
 */
export async function openWindow(
  root: () => any,
  options: WindowOptions = {}
): Promise<HollowWindow> {
  const app = await createWindow(root, options);
  void app.run();
  return app;
}

/** Creates and starts a Hollow application window. */
export async function launchApp(
  root: () => any,
  options: WindowOptions = {}
): Promise<HollowWindow> {
  if (launchHandler) return launchHandler(root, options);
  const app = await createWindow(root, options);
  // Start the native event loop without blocking the caller until the window closes.
  void app.run();
  return app;
}
