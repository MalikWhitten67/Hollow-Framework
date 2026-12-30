import { useTheme } from "../styling/theme";

export function Divider({ color, thickness = 1, style }: { color?: string; thickness?: number; style?: Record<string, unknown> }) {
  const theme = useTheme();
  return <box style={{ width: "100%", height: thickness, background: color ?? theme.colors.border, ...(style ?? {}) }} />;
}
