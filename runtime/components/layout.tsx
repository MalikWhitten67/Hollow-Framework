import type { HollowChild } from "../jsx-runtime";

export interface LayoutProps {
  children?: HollowChild;
  gap?: number;
  padding?: number;
  width?: number;
  height?: number;
  className?: string;
  attributes?: Record<string, string | number | boolean>;
  style?: Record<string, unknown>;
}

export function Column({ children, gap = 0, padding, width, height, className, attributes, style }: LayoutProps) {
  return <column {...attributes} className={className} style={{ flexDirection: "column", gap, padding, width, height, ...(style ?? {}) }}>{children}</column>;
}

export function Row({ children, gap = 0, padding, width, height, className, attributes, style }: LayoutProps) {
  return <row {...attributes} className={className} style={{ flexDirection: "row", gap, padding, width, height, ...(style ?? {}) }}>{children}</row>;
}

export function Text({ children, style }: { children?: HollowChild; style?: Record<string, unknown> }) {
  return <p style={style}>{children}</p>;
}
