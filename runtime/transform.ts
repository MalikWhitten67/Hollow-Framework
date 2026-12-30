/**
 * Paint-stage affine transforms.
 *
 * A transform never changes layout geometry: nodes are laid out exactly as
 * usual and the paint stage records a 2D affine matrix on each drawing
 * command. Native backends apply the matrix while drawing the primitive, so
 * rotation, scaling and translation work for boxes, borders, gradients, text
 * and images without touching layout or hit testing.
 *
 * Matrix layout matches CSS \`matrix(a, b, c, d, e, f)\`:
 *   x' = a*x + c*y + e
 *   y' = b*x + d*y + f
 */

export interface TransformMatrix {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}

export type TransformInput = string | TransformMatrix | null | undefined;

export interface TransformSize {
  width: number;
  height: number;
}

export const IDENTITY_TRANSFORM: TransformMatrix = Object.freeze({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });

const EPSILON = 1e-6;

export function identityTransform(): TransformMatrix {
  return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
}

export function translateMatrix(x: number, y: number = 0): TransformMatrix {
  return { a: 1, b: 0, c: 0, d: 1, e: x, f: y };
}

export function scaleMatrix(x: number, y: number = x): TransformMatrix {
  return { a: x, b: 0, c: 0, d: y, e: 0, f: 0 };
}

export function rotateMatrix(degrees: number): TransformMatrix {
  const radians = (degrees * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  return { a: cos, b: sin, c: -sin, d: cos, e: 0, f: 0 };
}

/** CSS skew(ax, ay): x is skewed by ax degrees, y by ay degrees. */
export function skewMatrix(axDegrees: number, ayDegrees: number = 0): TransformMatrix {
  return {
    a: 1,
    b: Math.tan((ayDegrees * Math.PI) / 180),
    c: Math.tan((axDegrees * Math.PI) / 180),
    d: 1,
    e: 0,
    f: 0,
  };
}

/** Matrix product \`left * right\`: right is applied to a point first. */
export function multiplyTransform(left: TransformMatrix, right: TransformMatrix): TransformMatrix {
  return {
    a: left.a * right.a + left.c * right.b,
    b: left.b * right.a + left.d * right.b,
    c: left.a * right.c + left.c * right.d,
    d: left.b * right.c + left.d * right.d,
    e: left.a * right.e + left.c * right.f + left.e,
    f: left.b * right.e + left.d * right.f + left.f,
  };
}

export function isIdentityTransform(matrix: TransformMatrix | null | undefined): boolean {
  if (!matrix) return true;
  return (
    Math.abs(matrix.a - 1) <= EPSILON &&
    Math.abs(matrix.b) <= EPSILON &&
    Math.abs(matrix.c) <= EPSILON &&
    Math.abs(matrix.d - 1) <= EPSILON &&
    Math.abs(matrix.e) <= EPSILON &&
    Math.abs(matrix.f) <= EPSILON
  );
}

export function transformPoint(matrix: TransformMatrix, x: number, y: number): { x: number; y: number } {
  return { x: matrix.a * x + matrix.c * y + matrix.e, y: matrix.b * x + matrix.d * y + matrix.f };
}

export interface TransformBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Axis-aligned bounding box of a transformed rectangle. */
export function transformRectBounds(
  matrix: TransformMatrix,
  x: number,
  y: number,
  width: number,
  height: number
): TransformBounds {
  const p0 = transformPoint(matrix, x, y);
  const p1 = transformPoint(matrix, x + width, y);
  const p2 = transformPoint(matrix, x + width, y + height);
  const p3 = transformPoint(matrix, x, y + height);
  const minX = Math.min(p0.x, p1.x, p2.x, p3.x);
  const maxX = Math.max(p0.x, p1.x, p2.x, p3.x);
  const minY = Math.min(p0.y, p1.y, p2.y, p3.y);
  const maxY = Math.max(p0.y, p1.y, p2.y, p3.y);
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

function normalizeMatrix(value: TransformMatrix): TransformMatrix | null {
  const a = Number(value.a), b = Number(value.b), c = Number(value.c);
  const d = Number(value.d), e = Number(value.e), f = Number(value.f);
  if (![a, b, c, d, e, f].every(Number.isFinite)) return null;
  return { a, b, c, d, e, f };
}

const NUMBER_PATTERN = "[+-]?(?:\\d+\\.?\\d*|\\.\\d+)(?:e[+-]?\\d+)?";
const LENGTH_RE = new RegExp("^(" + NUMBER_PATTERN + ")(px|%)?$", "i");
const ANGLE_RE = new RegExp("^(" + NUMBER_PATTERN + ")(deg|grad|rad|turn)?$", "i");
const SCALE_RE = new RegExp("^(" + NUMBER_PATTERN + ")(%)?$", "i");
const NUMBER_RE = new RegExp("^" + NUMBER_PATTERN + "$", "i");
const FUNCTION_RE = /^([a-zA-Z][a-zA-Z0-9]*)\(/;

function parseLength(token: string, percentBase: number, allowPercent: boolean): number | null {
  const match = LENGTH_RE.exec(token.trim());
  if (!match) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value)) return null;
  if ((match[2] ?? "").toLowerCase() === "%") {
    return allowPercent ? (value / 100) * percentBase : null;
  }
  return value;
}

function parseAngle(token: string): number | null {
  const match = ANGLE_RE.exec(token.trim());
  if (!match) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value)) return null;
  switch ((match[2] ?? "deg").toLowerCase()) {
    case "deg": return value;
    case "grad": return value * 0.9;
    case "rad": return (value * 180) / Math.PI;
    case "turn": return value * 360;
    default: return null;
  }
}

function parseScaleFactor(token: string): number | null {
  const match = SCALE_RE.exec(token.trim());
  if (!match) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value)) return null;
  return match[2] ? value / 100 : value;
}

function parsePlainNumber(token: string): number | null {
  const text = token.trim();
  if (!NUMBER_RE.test(text)) return null;
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
}

function transformFunction(name: string, args: string[], size: TransformSize): TransformMatrix | null {
  const width = Number.isFinite(size.width) ? size.width : 0;
  const height = Number.isFinite(size.height) ? size.height : 0;
  switch (name) {
    case "translate": {
      if (args.length < 1 || args.length > 2) return null;
      const x = parseLength(args[0], width, true);
      const y = args.length === 2 ? parseLength(args[1], height, true) : 0;
      return x === null || y === null ? null : translateMatrix(x, y);
    }
    case "translatex": {
      if (args.length !== 1) return null;
      const x = parseLength(args[0], width, true);
      return x === null ? null : translateMatrix(x, 0);
    }
    case "translatey": {
      if (args.length !== 1) return null;
      const y = parseLength(args[0], height, true);
      return y === null ? null : translateMatrix(0, y);
    }
    case "scale": {
      if (args.length < 1 || args.length > 2) return null;
      const x = parseScaleFactor(args[0]);
      const y = args.length === 2 ? parseScaleFactor(args[1]) : x;
      return x === null || y === null ? null : scaleMatrix(x, y);
    }
    case "scalex": {
      if (args.length !== 1) return null;
      const x = parseScaleFactor(args[0]);
      return x === null ? null : scaleMatrix(x, 1);
    }
    case "scaley": {
      if (args.length !== 1) return null;
      const y = parseScaleFactor(args[0]);
      return y === null ? null : scaleMatrix(1, y);
    }
    case "rotate": {
      if (args.length !== 1) return null;
      const degrees = parseAngle(args[0]);
      return degrees === null ? null : rotateMatrix(degrees);
    }
    case "skew": {
      if (args.length < 1 || args.length > 2) return null;
      const ax = parseAngle(args[0]);
      const ay = args.length === 2 ? parseAngle(args[1]) : 0;
      return ax === null || ay === null ? null : skewMatrix(ax, ay);
    }
    case "skewx": {
      if (args.length !== 1) return null;
      const ax = parseAngle(args[0]);
      return ax === null ? null : skewMatrix(ax, 0);
    }
    case "skewy": {
      if (args.length !== 1) return null;
      const ay = parseAngle(args[0]);
      return ay === null ? null : skewMatrix(0, ay);
    }
    case "matrix": {
      if (args.length !== 6) return null;
      const values = args.map(parsePlainNumber);
      if (values.some((value) => value === null)) return null;
      const [a, b, c, d, e, f] = values as number[];
      return { a, b, c, d, e, f };
    }
    default:
      return null;
  }
}

/**
 * Parses a CSS transform list (or a matrix object) into one affine matrix.
 * Returns null when the value cannot be parsed; callers treat that as the
 * identity transform and report a paint diagnostic. Percentages in translate
 * functions resolve against the node's own width/height.
 */
export function parseTransform(value: TransformInput, size: TransformSize = { width: 0, height: 0 }): TransformMatrix | null {
  if (value === null || value === undefined) return identityTransform();
  if (typeof value !== "string") {
    if (typeof value !== "object") return null;
    return normalizeMatrix(value);
  }
  const source = value.trim();
  if (!source || /^none$/i.test(source)) return identityTransform();

  let result = identityTransform();
  let index = 0;
  let functions = 0;
  while (index < source.length) {
    while (index < source.length && /[\s,]/.test(source[index])) index++;
    if (index >= source.length) break;
    const head = FUNCTION_RE.exec(source.slice(index));
    if (!head) return null;
    const name = head[1].toLowerCase();
    const argsStart = index + head[0].length;
    const close = source.indexOf(")", argsStart);
    if (close < 0) return null;
    const args = source.slice(argsStart, close).split(/[\s,]+/).filter(Boolean);
    const matrix = transformFunction(name, args, size);
    if (!matrix) return null;
    result = multiplyTransform(result, matrix);
    functions++;
    index = close + 1;
  }
  return functions > 0 ? result : null;
}

export interface TransformOriginPoint {
  x: number;
  y: number;
}

function originValue(token: string, base: number): number | null {
  switch (token.toLowerCase()) {
    case "left":
    case "top":
      return 0;
    case "center":
      return base / 2;
    case "right":
    case "bottom":
      return base;
    default:
      return parseLength(token, base, true);
  }
}

/**
 * Resolves CSS \`transform-origin\` to pixels relative to the node's top-left
 * corner. Defaults to the centre of the box; unparseable values fall back to
 * the centre.
 */
export function parseTransformOrigin(
  value: string | null | undefined,
  width: number,
  height: number
): TransformOriginPoint {
  const fallback = { x: width / 2, y: height / 2 };
  if (typeof value !== "string") return fallback;
  const tokens = value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0 || tokens.length > 2) return fallback;

  const isXKeyword = (token: string) => token === "left" || token === "right";
  const isYKeyword = (token: string) => token === "top" || token === "bottom";

  let xToken: string;
  let yToken: string;
  if (tokens.length === 1) {
    if (isYKeyword(tokens[0])) {
      xToken = "center";
      yToken = tokens[0];
    } else {
      xToken = tokens[0];
      yToken = "center";
    }
  } else {
    const [first, second] = tokens;
    if (isYKeyword(first)) {
      xToken = second;
      yToken = first;
    } else if (isYKeyword(second)) {
      xToken = first;
      yToken = second;
    } else if (isXKeyword(first)) {
      xToken = first;
      yToken = second;
    } else if (isXKeyword(second)) {
      xToken = second;
      yToken = first;
    } else {
      xToken = first;
      yToken = second;
    }
  }

  if (isYKeyword(xToken) || isXKeyword(yToken)) return fallback;
  const x = originValue(xToken, width);
  const y = originValue(yToken, height);
  if (x === null || y === null) return fallback;
  return { x, y };
}
