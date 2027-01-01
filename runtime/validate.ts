/**
 * Actionable runtime diagnostics.
 *
 * Three small validators share the deduplicated diagnostics ring in
 * devtools.ts:
 *
 *   - Host props: invalid event handlers, unknown/typo props with a did-you-mean,
 *     and misuse of style-only values (for example style="..." instead of an object).
 *   - Inline styles: unsupported style keys, likely typos (backgroundColour,
 *     paddingHorizontal, kebab-case keys), invalid enum values and non-numeric lengths.
 *   - Layout overflow: a visible, non-root container whose in-flow child extends past
 *     its right or bottom edge, with a concrete suggestion (fix the size, let it be
 *     auto, or set overflow).
 *
 * The module only imports devtools and types, so renderer.ts and layout.ts can both
 * call it without a runtime cycle.
 */
import { reportDiagnostic } from "./devtools";
import type { RenderNode } from "./renderer";
import type { LayoutNode } from "./layout";

/** Style keys the layout/paint runtime or generated inline CSS understands. */
export const INLINE_STYLE_KEYS: ReadonlySet<string> = new Set([
  // Box model
  "width", "height", "minWidth", "maxWidth", "minHeight", "maxHeight", "aspectRatio", "boxSizing",
  "padding", "paddingX", "paddingY", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft",
  "margin", "marginX", "marginY", "marginTop", "marginRight", "marginBottom", "marginLeft",
  "marginInline", "marginInlineStart", "marginInlineEnd", "marginBlock", "marginBlockStart", "marginBlockEnd",
  "paddingInline", "paddingInlineStart", "paddingInlineEnd", "paddingBlock", "paddingBlockStart", "paddingBlockEnd",
  "inset", "insetInline", "insetInlineStart", "insetInlineEnd", "insetBlock", "insetBlockStart", "insetBlockEnd",
  "top", "right", "bottom", "left", "zIndex",
  // Flex / flow
  "display", "flex", "flexGrow", "flexShrink", "flexBasis", "flexDirection", "flexWrap",
  "alignItems", "alignSelf", "justifyContent", "gap", "rowGap", "columnGap", "gridTemplateColumns",
  // Positioning / clipping
  "position", "overflow", "visibility", "opacity", "cursor",
  // Paint
  "color", "background", "backgroundImage", "backgroundGradient", "border", "borderRadius",
  "borderWidth", "borderColor", "borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth",
  "boxShadow", "transform", "transformOrigin", "objectFit",
  // Text
  "fontSize", "fontFamily", "fontWeight", "fontStyle", "lineHeight",
  "textAlign", "whiteSpace", "textOverflow", "textDecoration", "direction",
  // Transitions
  "transition", "transitionProperty", "transitionDuration", "transitionTimingFunction", "transitionDelay",
]);

/** Props consumed by the runtime itself or accepted as pass-through HTML attributes. */
const RUNTIME_HOST_PROPS: ReadonlySet<string> = new Set([
  "children", "key", "ref", "style", "class", "className", "id", "text", "src", "alt",
  "objectFit", "resizeMode", "value", "selectionStart", "selectionEnd", "caretPosition",
  "focusable", "tabIndex",
  "type", "name", "disabled", "checked", "selected", "required", "readOnly", "multiple",
  "placeholder", "title", "role", "href", "target", "rel", "download", "draggable",
  "contentEditable", "spellCheck", "accept", "action", "method", "autoComplete",
  "min", "max", "step", "rows", "cols", "wrap", "htmlFor", "for", "form", "pattern",
  "minLength", "maxLength", "inputMode", "dir", "lang", "hidden", "open", "autofocus", "autoFocus",
]);

/** Event handlers wired into LayoutNode by runtime/layout.ts. */
const HOST_EVENT_HANDLERS: ReadonlySet<string> = new Set([
  "onBlur", "onFocus", "onClick", "onMouseDown", "onMouseMove", "onMouseUp",
  "onMouseEnter", "onMouseLeave", "onWheel", "onKeyDown", "onKeyUp", "onTextInput", "onSetValue",
]);

const STYLE_KEY_ALIASES: Record<string, string> = {
  backgroundcolor: "background",
  backgroundcolour: "background",
  bg: "background",
  bgcolor: "background",
  colour: "color",
  textcolor: "color",
  paddinghorizontal: "paddingX",
  paddingvertical: "paddingY",
  marginhorizontal: "marginX",
  marginvertical: "marginY",
  bordershape: "borderRadius",
  borderstyle: "border",
  overflowx: "overflow",
  overflowy: "overflow",
  outline: "borderWidth",
  shadow: "boxShadow",
  gradient: "backgroundGradient",
  align: "alignItems",
  justify: "justifyContent",
};

const PROP_ALIASES: Record<string, string> = {
  classname: "className",
  class: "className",
  htmlfor: "htmlFor",
  readonly: "readOnly",
  tabindex: "tabIndex",
  autofocus: "autoFocus",
  autocomplete: "autoComplete",
  contenteditable: "contentEditable",
  spellcheck: "spellCheck",
  onclick: "onClick",
  onmousedown: "onMouseDown",
  onmouseup: "onMouseUp",
  onmousemove: "onMouseMove",
  onmouseenter: "onMouseEnter",
  onmouseleave: "onMouseLeave",
  onwheel: "onWheel",
  onkeydown: "onKeyDown",
  onkeyup: "onKeyUp",
  ontextinput: "onTextInput",
  onsetvalue: "onSetValue",
  onfocus: "onFocus",
  onblur: "onBlur",
  "aria-label": "aria-label",
  "background-color": "background",
  "font-size": "fontSize",
  "border-radius": "borderRadius",
};

function levenshtein(a: string, b: string): number {
  const left = a.toLowerCase();
  const right = b.toLowerCase();
  if (left === right) return 0;
  const previous = new Array<number>(right.length + 1);
  const current = new Array<number>(right.length + 1);
  for (let j = 0; j <= right.length; j++) previous[j] = j;
  for (let i = 1; i <= left.length; i++) {
    current[0] = i;
    for (let j = 1; j <= right.length; j++) {
      const cost = left[i - 1] === right[j - 1] ? 0 : 1;
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost);
    }
    for (let j = 0; j <= right.length; j++) previous[j] = current[j];
  }
  return previous[right.length];
}

function suggest(name: string, candidates: readonly string[], aliases?: Record<string, string>): string | undefined {
  const lower = name.toLowerCase();
  if (aliases && aliases[lower]) return aliases[lower];
  // A kebab-case key in an inline style object maps to its camelCase form.
  if (name.includes("-")) {
    const camel = name.replace(/-+([a-z0-9])/g, (_match, letter: string) => letter.toUpperCase());
    if (candidates.includes(camel)) return camel;
  }
  let best: string | undefined;
  let bestDistance = Infinity;
  for (const candidate of candidates) {
    // Case-only differences still count as one edit so "onclick" finds "onClick".
    const distance = levenshtein(name, candidate);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = candidate;
    }
  }
  const limit = name.length <= 2 ? 1 : Math.max(2, Math.min(3, Math.floor(name.length / 3)));
  return bestDistance <= limit ? best : undefined;
}

function valueKind(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "an array";
  if (typeof value === "number" && !Number.isFinite(value)) return String(value);
  return typeof value === "object" ? "an object" : typeof value === "string" ? "a string" : typeof value === "boolean" ? "a boolean" : typeof value;
}

function nodeLabel(type: string, props: Record<string, unknown>, path?: string): string {
  const id = typeof props.id === "string" && props.id ? "#" + props.id : "";
  const where = path ?? (typeof props.__hollowPath === "string" ? props.__hollowPath : undefined);
  return where ? "<" + type + id + "> at " + where : "<" + type + id + ">";
}

function isStyleKey(key: string): boolean {
  return INLINE_STYLE_KEYS.has(key);
}

function isHtmlAttribute(key: string): boolean {
  return key.startsWith("data-") || key.startsWith("aria-") || RUNTIME_HOST_PROPS.has(key);
}

const STYLE_ENUMS: Record<string, readonly string[]> = {
  display: ["flex", "inline-flex", "block", "inline-block", "inline", "grid", "none", "contents"],
  position: ["static", "relative", "absolute", "fixed"],
  flexDirection: ["row", "column", "row-reverse", "column-reverse"],
  alignItems: ["flex-start", "center", "flex-end", "stretch"],
  alignSelf: ["auto", "flex-start", "center", "flex-end", "stretch"],
  justifyContent: ["flex-start", "center", "flex-end", "space-between", "space-around", "space-evenly"],
  textAlign: ["left", "center", "right", "start", "end"],
  whiteSpace: ["normal", "nowrap", "pre", "pre-wrap", "pre-line"],
  textOverflow: ["clip", "ellipsis"],
  overflow: ["visible", "hidden", "auto", "scroll"],
  visibility: ["visible", "hidden"],
  boxSizing: ["content-box", "border-box"],
  direction: ["ltr", "rtl"],
  cursor: ["default", "pointer", "text", "ns-resize", "ew-resize", "wait", "crosshair"],
  objectFit: ["stretch", "fill", "contain", "cover", "none", "center", "scale-down"],
  flexWrap: ["nowrap", "wrap", "wrap-reverse"],
  fontStyle: ["normal", "italic", "oblique"],
  textDecoration: ["none", "underline", "line-through", "overline"],
};

const LENGTH_KEYS: ReadonlySet<string> = new Set([
  "width", "height", "minWidth", "maxWidth", "minHeight", "maxHeight",
  "padding", "paddingX", "paddingY", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft",
  "margin", "marginX", "marginY", "marginTop", "marginRight", "marginBottom", "marginLeft",
  "marginInline", "marginInlineStart", "marginInlineEnd", "marginBlock", "marginBlockStart", "marginBlockEnd",
  "paddingInline", "paddingInlineStart", "paddingInlineEnd", "paddingBlock", "paddingBlockStart", "paddingBlockEnd",
  "inset", "insetInline", "insetInlineStart", "insetInlineEnd", "insetBlock", "insetBlockStart", "insetBlockEnd",
  "top", "right", "bottom", "left", "gap", "rowGap", "columnGap", "fontSize", "lineHeight",
  "borderRadius", "borderWidth", "borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth",
]);

const LENGTH_SHORTHAND_KEYS: ReadonlySet<string> = new Set([
  "margin", "padding", "inset", "marginInline", "marginBlock", "paddingInline", "paddingBlock", "insetInline", "insetBlock",
]);

const STRICT_NUMBER_KEYS: ReadonlySet<string> = new Set(["zIndex", "aspectRatio", "flexGrow", "flexShrink"]);

const COLOR_KEYS: ReadonlySet<string> = new Set([
  "color", "background", "backgroundImage", "borderColor", "border", "boxShadow", "fontFamily", "transformOrigin",
]);

const LENGTH_PATTERN = /^-?(?:(?:\d+\.?\d*|\.\d+)(?:px|%|em|rem|vw|vh|vmin|vmax|ch|ex)?|auto|fit-content|max-content|min-content)$/i;
const NUMBER_PATTERN = /^-?(?:\d+\.?\d*|\.\d+)$/;

function reportStyle(label: string, key: string, problem: string, fix?: string): void {
  const hint = fix ? " " + fix : "";
  reportDiagnostic("warn", "style", label + ': style "' + key + '" ' + problem + "." + hint);
}

function validateStyleProperty(key: string, value: unknown, label: string): void {
  // undefined/null are often produced by conditional spreads; layout ignores them.
  if (value === undefined || value === null) return;

  const allowed = STYLE_ENUMS[key];
  if (allowed && (typeof value !== "string" || !allowed.includes(value))) {
    reportStyle(label, key, "has unsupported value " + JSON.stringify(value), "Expected one of: " + allowed.join(", ") + ".");
    return;
  }

  if (key === "opacity") {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
      reportStyle(label, key, "must be a number from 0 to 1, received " + JSON.stringify(value), 'Example: opacity: 0.5 (not "50%").');
    }
    return;
  }

  if (STRICT_NUMBER_KEYS.has(key)) {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      reportStyle(label, key, "must be a finite number, received " + valueKind(value), "Example: " + key + ": 1.");
    } else if ((key === "aspectRatio" || key === "flexGrow" || key === "flexShrink") && value < 0) {
      reportStyle(label, key, "must be zero or greater, received " + value);
    }
    return;
  }

  if (key === "flex") {
    const valid = (typeof value === "number" && Number.isFinite(value) && value >= 0) || value === "none" || value === "auto" || (typeof value === "string" && NUMBER_PATTERN.test(value));
    if (!valid) reportStyle(label, key, "must be a non-negative number, \"none\" or \"auto\", received " + JSON.stringify(value), "Example: flex: 1.");
    return;
  }

  if (key === "flexBasis") {
    const valid = (typeof value === "number" && Number.isFinite(value)) || value === "auto" || value === "content" || (typeof value === "string" && LENGTH_PATTERN.test(value));
    if (!valid) reportStyle(label, key, "must be a number, a CSS length, \"auto\" or \"content\", received " + JSON.stringify(value));
    return;
  }

  if (LENGTH_SHORTHAND_KEYS.has(key)) {
    const validNumber = typeof value === "number" && Number.isFinite(value);
    const validString = typeof value === "string" && value.trim().split(/\s+/).every((token) => LENGTH_PATTERN.test(token));
    if (!validNumber && !validString) {
      reportStyle(label, key, "must be a number or 1-4 CSS lengths, received " + JSON.stringify(typeof value === "string" ? value : valueKind(value)), "Example: " + key + ": \"4px 8px\".");
    }
    return;
  }

  if (LENGTH_KEYS.has(key)) {
    const validNumber = typeof value === "number" && Number.isFinite(value);
    const validString = typeof value === "string" && LENGTH_PATTERN.test(value.trim());
    if (!validNumber && !validString) {
      reportStyle(label, key, "must be a number or CSS length, received " + JSON.stringify(typeof value === "string" ? value : valueKind(value)), "Example: " + key + ": 240 (or \"100%\").");
    }
    return;
  }

  if (key === "fontWeight") {
    const valid = (typeof value === "number" && Number.isFinite(value) && value > 0) || (typeof value === "string" && ["normal", "bold", "bolder", "lighter"].includes(value.trim().toLowerCase())) || (typeof value === "string" && NUMBER_PATTERN.test(value));
    if (!valid) reportStyle(label, key, "must be a weight from 100 to 900 or a keyword such as \"bold\", received " + JSON.stringify(value));
    return;
  }

  if (key === "backgroundGradient") {
    const record = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
    const valid = !!record && typeof record.from === "string" && typeof record.to === "string" &&
      (record.direction === undefined || record.direction === "vertical" || record.direction === "horizontal");
    if (!valid) reportStyle(label, key, "must be { from: color, to: color, direction?: \"vertical\" | \"horizontal\" }, received " + valueKind(value));
    return;
  }

  if (key === "transform") {
    const valid = typeof value === "string" || (value !== null && typeof value === "object" && !Array.isArray(value));
    if (!valid) reportStyle(label, key, "must be a CSS transform string or matrix { a, b, c, d, e, f }, received " + valueKind(value));
    return;
  }

  if (COLOR_KEYS.has(key)) {
    if (typeof value !== "string" && typeof value !== "number") {
      reportStyle(label, key, "must be a string, received " + valueKind(value), 'Example: color: "#0f172a".');
    }
  }
}

interface StyleOwner {
  props: Record<string, unknown>;
  path: string;
}

/** Validates a host element's props and inline style object. */
export function validateHostProps(type: string, props: Record<string, unknown>, path: string): void {
  const label = nodeLabel(type, props, path);

  if (props.style !== undefined && props.style !== null) {
    if (typeof props.style !== "object" || Array.isArray(props.style)) {
      reportStyle(label, "style", "must be an object, received " + valueKind(props.style), 'Example: style={{ width: 240, background: "#0f172a" }}.');
    } else {
      for (const [key, value] of Object.entries(props.style as Record<string, unknown>)) {
        if (value === undefined || value === null) continue;
        if (!isStyleKey(key)) {
          const suggestion = suggestStyle(key);
          reportDiagnostic("warn", "style", label + ': unsupported style "' + key + '".' + (suggestion ? ' Did you mean "' + suggestion + '"?' : " Remove it or move it to a stylesheet."));
          continue;
        }
        validateStyleProperty(key, value, label);
      }
    }
  }

  for (const [key, value] of Object.entries(props)) {
    if (key === "style" || key.startsWith("__")) continue;
    if (key === "children" || key === "key" || key === "ref") continue;

    if (HOST_EVENT_HANDLERS.has(key)) {
      if (value !== undefined && value !== null && typeof value !== "function") {
        reportDiagnostic("warn", "props", label + ': event handler "' + key + '" must be a function, received ' + valueKind(value) + ". Pass a function such as " + key + "={() => ...} instead of a string.");
      }
      continue;
    }

    if (isStyleKey(key)) {
      validateStyleProperty(key, value, label);
      continue;
    }

    if (isHtmlAttribute(key) || RUNTIME_HOST_PROPS.has(key)) {
      if (key === "focusable" && value !== undefined && typeof value !== "boolean") {
        reportDiagnostic("warn", "props", label + ': prop "focusable" must be a boolean, received ' + valueKind(value) + ".");
      } else if (key === "tabIndex" && value !== undefined && (typeof value !== "number" || !Number.isFinite(value))) {
        reportDiagnostic("warn", "props", label + ': prop "tabIndex" must be a number, received ' + valueKind(value) + ".");
      } else if (key === "text" && value !== undefined && typeof value !== "string" && typeof value !== "number") {
        reportDiagnostic("warn", "props", label + ': prop "text" must be a string or number, received ' + valueKind(value) + ".");
      } else if (key === "src" && value !== undefined && value !== null && typeof value !== "string") {
        reportDiagnostic("warn", "props", label + ': prop "src" must be a string, received ' + valueKind(value) + ". Pass a local/bundled path, data URL or remote URL string.");
      }
      continue;
    }

    const suggestion = suggest(key, PROP_CANDIDATES, PROP_ALIASES);
    const isHandler = key.startsWith("on");
    reportDiagnostic(
      "warn",
      "props",
      label + ': unknown ' + (isHandler ? "event handler" : "prop") + ' "' + key + '".' +
        (suggestion ? ' Did you mean "' + suggestion + '"?' : " Remove it or pass styling through style={{ ... }}.") +
        (isHandler && !suggestion ? " Host elements support onClick, onKeyDown, onKeyUp, onTextInput, onFocus, onBlur and mouse handlers." : "")
    );
  }
}

function suggestStyle(key: string): string | undefined {
  return suggest(key, STYLE_KEY_CANDIDATES, STYLE_KEY_ALIASES);
}

const STYLE_KEY_CANDIDATES: readonly string[] = [...INLINE_STYLE_KEYS];
const PROP_CANDIDATES: readonly string[] = [
  ...new Set([
    ...INLINE_STYLE_KEYS,
    ...RUNTIME_HOST_PROPS,
    ...HOST_EVENT_HANDLERS,
  ]),
];

/** Validates an inline style object outside renderer (used by tests/tools). */
export function validateInlineStyle(style: Record<string, unknown>, owner: StyleOwner): void {
  validateHostProps("box", { style, id: owner.props.id }, owner.path);
}

/**
 * Reports non-positioned children that extend past the right or bottom edge of a
 * visible parent. Top-level nodes are skipped because the window scrolls a tall
 * root by design, and absolute/fixed children, hidden subtrees and clipping or
 * scrolling containers are ignored.
 */
export function reportLayoutOverflow(roots: readonly LayoutNode[]): void {
  const TOLERANCE = 1;
  const visit = (parent: LayoutNode, hiddenAncestor: boolean): void => {
    const hidden = hiddenAncestor || parent.visibility === "hidden";
    const clipped = parent.overflow === "hidden" || parent.overflow === "auto" || parent.overflow === "scroll";
    if (!hidden && !clipped) {
      const parentRight = parent.x + parent.width;
      const parentBottom = parent.y + parent.height;
      for (const child of parent.children) {
        if (child.position === "absolute" || child.position === "fixed") continue;
        if (child.visibility === "hidden") continue;
        const overflowRight = child.x + child.width - parentRight;
        const overflowBottom = child.y + child.height - parentBottom;
        const right = overflowRight > TOLERANCE ? Math.round(overflowRight) : 0;
        const bottom = overflowBottom > TOLERANCE ? Math.round(overflowBottom) : 0;
        if (right === 0 && bottom === 0) continue;
        const where = [right > 0 ? right + "px past the right edge" : "", bottom > 0 ? bottom + "px past the bottom edge" : ""].filter(Boolean).join(" and ");
        const parentLabel = nodeLabel(parent.type, { id: parent.id }, parent.path);
        const childLabel = nodeLabel(child.type, { id: child.id }, child.path);
        reportDiagnostic(
          "warn",
          "layout",
          childLabel + " overflows " + parentLabel + " by " + where + " (" + Math.round(parent.width) + "x" + Math.round(parent.height) + "). " +
            'Give "' + (parent.type === "row" || parent.type === "column" ? parent.type : "box") + '" a larger size or let it size to content, reduce the child, or set overflow: "hidden" | "auto" if clipping/scrolling is intended.'
        );
      }
    }
    for (const child of parent.children) visit(child, hidden);
  };
  for (const root of roots) visit(root, false);
}
