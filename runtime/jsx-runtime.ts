export type HollowChild = HollowElement | string | number | boolean | null | undefined | HollowChild[];
export type HollowType = string | ((props: Record<string, unknown>) => HollowChild);
export interface HollowElement { type: HollowType | typeof Fragment; props: Record<string, unknown>; key: string | number | null; }
const fragmentSymbol = Symbol.for("hollow.fragment");
export const Fragment = fragmentSymbol as unknown as (props: { children?: HollowChild }) => HollowChild;

export interface HollowContext<T> {
  _currentValue: T;
  _defaultValue: T;
  Provider: ((props: { value: T; children?: HollowChild }) => HollowChild) & { __hollowContext?: HollowContext<T> };
}
export function createContext<T>(defaultValue: T): HollowContext<T> {
  const context = { _currentValue: defaultValue, _defaultValue: defaultValue } as HollowContext<T>;
  const Provider = ((props: { value: T; children?: HollowChild }) => props.children) as HollowContext<T>["Provider"];
  Provider.__hollowContext = context;
  context.Provider = Provider;
  return context;
}

function createElement(type: HollowElement["type"], props: Record<string, unknown> | null, key?: string | number): HollowElement {
  return { type, props: props ?? {}, key: key ?? null };
}
export function jsx(type: HollowElement["type"], props: Record<string, unknown> | null, key?: string | number): HollowElement {
  return createElement(type, props, key);
}
export function jsxs(type: HollowElement["type"], props: Record<string, unknown> | null, key?: string | number): HollowElement {
  return createElement(type, props, key);
}
export function jsxDEV(type: HollowElement["type"], props: Record<string, unknown> | null, key?: string | number): HollowElement {
  return createElement(type, props, key);
}
declare global {
  namespace JSX {
    interface IntrinsicAttributes { key?: string | number; }
    interface IntrinsicElements { [elementName: string]: Record<string, unknown>; }
  }
}
