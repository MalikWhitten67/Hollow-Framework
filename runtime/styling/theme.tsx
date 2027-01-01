import { createContext } from "../jsx-runtime";
import { useContext } from "../hooks";
import type { HollowChild } from "../jsx-runtime";
import { isHighContrast } from "../a11y-config";

/**
 * Hollow's default design tokens. The default (light) set follows shadcn/ui's
 * neutral theme, converted from OKLCH to hex. Native paint commands carry an
 * ARGB alpha byte for translucent colours, so scrim tokens such as `overlay`
 * use `rgba(...)` while the opaque palette stays hex. Every built-in component
 * reads these tokens through useTheme(), so restyling an app is a matter of
 * overriding tokens with ThemeProvider instead of importing another library.
 *
 * `overlay` is a Hollow-specific token: a translucent black scrim
 * (`rgba(0, 0, 0, 0.5)`) painted behind modal panels in both themes.
 */
export interface ThemeColors {
  background: string;
  foreground: string;
  card: string;
  cardForeground: string;
  popover: string;
  popoverForeground: string;
  primary: string;
  primaryForeground: string;
  secondary: string;
  secondaryForeground: string;
  muted: string;
  mutedForeground: string;
  accent: string;
  accentForeground: string;
  destructive: string;
  destructiveForeground: string;
  border: string;
  input: string;
  ring: string;
  overlay: string;
  sidebar: string;
  sidebarForeground: string;
  sidebarPrimary: string;
  sidebarPrimaryForeground: string;
  sidebarAccent: string;
  sidebarAccentForeground: string;
  sidebarBorder: string;
  sidebarRing: string;
  chart1: string;
  chart2: string;
  chart3: string;
  chart4: string;
  chart5: string;
}

export interface ThemeRadius {
  sm: number;
  md: number;
  lg: number;
  xl: number;
  full: number;
}

export interface HollowTheme {
  colors: ThemeColors;
  radius: ThemeRadius;
}

export type ThemeInput = {
  colors?: Partial<ThemeColors>;
  radius?: Partial<ThemeRadius>;
};

/** Default light token set (shadcn/ui neutral palette; rgba only for translucent tokens). */
export const lightTheme: HollowTheme = {
  colors: {
    background: "#ffffff",
    foreground: "#0a0a0a",
    card: "#ffffff",
    cardForeground: "#0a0a0a",
    popover: "#ffffff",
    popoverForeground: "#0a0a0a",
    primary: "#171717",
    primaryForeground: "#fafafa",
    secondary: "#f5f5f5",
    secondaryForeground: "#171717",
    muted: "#f5f5f5",
    mutedForeground: "#737373",
    accent: "#f5f5f5",
    accentForeground: "#171717",
    destructive: "#e7000b",
    destructiveForeground: "#fafafa",
    border: "#e5e5e5",
    input: "#e5e5e5",
    ring: "#a1a1a1",
    overlay: "rgba(0, 0, 0, 0.5)",
    sidebar: "#fafafa",
    sidebarForeground: "#0a0a0a",
    sidebarPrimary: "#171717",
    sidebarPrimaryForeground: "#fafafa",
    sidebarAccent: "#f5f5f5",
    sidebarAccentForeground: "#171717",
    sidebarBorder: "#e5e5e5",
    sidebarRing: "#a1a1a1",
    chart1: "#f54900",
    chart2: "#009689",
    chart3: "#104e8b",
    chart4: "#fe9a00",
    chart5: "#ffb900",
  },
  radius: { sm: 6, md: 8, lg: 10, xl: 14, full: 999 },
};

/** Dark counterpart of the same token set; opt in with ThemeProvider theme={darkTheme}. */
export const darkTheme: HollowTheme = {
  colors: {
    background: "#0a0a0a",
    foreground: "#fafafa",
    card: "#171717",
    cardForeground: "#fafafa",
    popover: "#171717",
    popoverForeground: "#fafafa",
    primary: "#e5e5e5",
    primaryForeground: "#171717",
    secondary: "#262626",
    secondaryForeground: "#fafafa",
    muted: "#262626",
    mutedForeground: "#a1a1a1",
    accent: "#262626",
    accentForeground: "#fafafa",
    destructive: "#ff6467",
    destructiveForeground: "#fafafa",
    border: "#2e2e2e",
    input: "#3a3a3a",
    ring: "#737373",
    overlay: "rgba(0, 0, 0, 0.5)",
    sidebar: "#171717",
    sidebarForeground: "#fafafa",
    sidebarPrimary: "#1447e6",
    sidebarPrimaryForeground: "#fafafa",
    sidebarAccent: "#262626",
    sidebarAccentForeground: "#fafafa",
    sidebarBorder: "#2e2e2e",
    sidebarRing: "#737373",
    chart1: "#1447e6",
    chart2: "#00bc7d",
    chart3: "#fd9a00",
    chart4: "#ad46ff",
    chart5: "#ff2056",
  },
  radius: lightTheme.radius,
};

/**
 * High-contrast token set used while the OS high-contrast setting (or the app's
 * highContrast: "on" option) is active: black surfaces, white text/borders and
 * bright yellow/cyan focus accents.
 */
export const highContrastTheme: HollowTheme = {
  colors: {
    background: "#000000",
    foreground: "#ffffff",
    card: "#000000",
    cardForeground: "#ffffff",
    popover: "#000000",
    popoverForeground: "#ffffff",
    primary: "#ffd400",
    primaryForeground: "#000000",
    secondary: "#1a1a1a",
    secondaryForeground: "#ffffff",
    muted: "#1a1a1a",
    mutedForeground: "#f0f0f0",
    accent: "#333333",
    accentForeground: "#ffffff",
    destructive: "#ff5c5c",
    destructiveForeground: "#000000",
    border: "#ffffff",
    input: "#ffffff",
    ring: "#00e5ff",
    overlay: "rgba(0, 0, 0, 0.8)",
    sidebar: "#000000",
    sidebarForeground: "#ffffff",
    sidebarPrimary: "#ffd400",
    sidebarPrimaryForeground: "#000000",
    sidebarAccent: "#333333",
    sidebarAccentForeground: "#ffffff",
    sidebarBorder: "#ffffff",
    sidebarRing: "#00e5ff",
    chart1: "#ffd400",
    chart2: "#00e5ff",
    chart3: "#ff8a00",
    chart4: "#ff5cff",
    chart5: "#7dff7d",
  },
  radius: lightTheme.radius,
};

/** Returns the high-contrast token set with the radius scale of `base`. */
export function resolveAccessibleTheme(base: HollowTheme): HollowTheme {
  return { colors: highContrastTheme.colors, radius: base.radius };
}

/** The token set components use when no ThemeProvider overrides it. */
export const defaultTheme: HollowTheme = lightTheme;

export const ThemeContext = createContext<HollowTheme>(lightTheme);

/** Merges partial token overrides over the light theme. */
export function mergeTheme(input?: ThemeInput | HollowTheme): HollowTheme {
  if (!input) return lightTheme;
  return {
    colors: { ...lightTheme.colors, ...(input.colors ?? {}) },
    radius: { ...lightTheme.radius, ...(input.radius ?? {}) },
  };
}

function kebabTokenName(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/([a-zA-Z])(\d)/g, "$1-$2")
    .toLowerCase();
}

/**
 * Maps a theme's tokens to CSS custom properties: every color becomes
 * `--<kebab-name>` (chart1 -> --chart-1) and every radius becomes
 * `--radius-<key>` in pixels (e.g. --radius-md: 8px). Themes with custom keys
 * beyond the known token set are included too.
 */
export function themeCssVariables(theme: HollowTheme = lightTheme): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const [key, value] of Object.entries(theme.colors)) {
    if (typeof value === "string") vars["--" + kebabTokenName(key)] = value;
  }
  for (const [key, value] of Object.entries(theme.radius)) {
    if (typeof value === "number") vars["--radius-" + kebabTokenName(key)] = value + "px";
  }
  return vars;
}

/**
 * Makes token overrides available to every Hollow component below it, and
 * publishes the same tokens as CSS custom properties on a `display: contents`
 * wrapper so stylesheets can read `var(--primary)`, `var(--radius-md)`, etc.
 * Nested providers inherit the inner variables through the CSS cascade.
 */
export function ThemeProvider({
  theme,
  children,
}: {
  theme?: ThemeInput | HollowTheme;
  children?: HollowChild;
}) {
  const merged = mergeTheme(theme);
  const effective = isHighContrast() ? resolveAccessibleTheme(merged) : merged;
  return (
    <ThemeContext.Provider value={effective}>
      <box style={{ display: "contents", ...themeCssVariables(effective) }}>
        {children}
      </box>
    </ThemeContext.Provider>
  );
}

/**
 * Reads the active token set. Defaults to the light theme; while OS/app high
 * contrast is active, returns the high-contrast palette with the active
 * theme's radius scale.
 */
export function useTheme(): HollowTheme {
  const theme = useContext(ThemeContext);
  return isHighContrast() ? resolveAccessibleTheme(theme) : theme;
}
