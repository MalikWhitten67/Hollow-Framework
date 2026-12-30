import { useCallback, useContext, useId, useMemo, useRef, useState } from "../hooks";
import { createContext, jsx } from "../jsx-runtime";
import type { HollowChild, HollowType } from "../jsx-runtime";
import type { HollowKeyEvent } from "../keyboard";
import { useTheme } from "../styling/theme";
import { reportDiagnostic } from "../devtools";

// ---------------------------------------------------------------------------
// Router / stack navigator
// ---------------------------------------------------------------------------

/** Route parameters passed to a screen; undefined values are dropped. */
export type RouteParams = Record<string, string | number | boolean | undefined>;

/** Props every route component receives (also available through the hooks). */
export interface RouteComponentProps {
  name: string;
  params: RouteParams;
}

/** A screen component registered in a Router's `routes` map. */
export type RouteComponent = (props: RouteComponentProps) => HollowChild;

/** One entry on the navigation stack. `key` is unique per push, so each entry gets its own screen instance. */
export interface RouteLocation {
  name: string;
  params: RouteParams;
  key: string;
}

/** Read-only view of the navigation stack. */
export interface RouteHistorySnapshot {
  /** Stack entries from the oldest (index 0) to the newest. */
  entries: RouteLocation[];
  /** Index of the active entry. */
  index: number;
}

export interface RouterNavigateOptions {
  /** Swap the active entry instead of pushing a new one. */
  replace?: boolean;
}

/** Navigation object returned by `useRouter()`. */
export interface RouterApi {
  /** The active entry, or null when the router has no routes. */
  location: RouteLocation | null;
  /** Name of the active route, or null when there are no routes. */
  name: string | null;
  /** Params of the active route (empty when there are no routes). */
  params: RouteParams;
  /** Current stack with its index. */
  history: RouteHistorySnapshot;
  canGoBack: boolean;
  canGoForward: boolean;
  /** True when `name` is a registered route. */
  hasRoute: (name: string) => boolean;
  /**
   * Pushes `name` with `params` (dropping any forward entries), or swaps the
   * active entry when `options.replace` is true. Unknown routes are ignored,
   * reported as a "router" diagnostic and return false.
   */
  navigate: (name: string, params?: RouteParams, options?: RouterNavigateOptions) => boolean;
  /** Replaces the active entry. Shorthand for navigate(name, params, { replace: true }). */
  replace: (name: string, params?: RouteParams) => boolean;
  /** Moves one entry back; false at the start of the stack. */
  back: () => boolean;
  /** Moves one entry forward; false at the end of the stack. */
  forward: () => boolean;
  /** Moves `delta` entries (negative = back), clamped to the stack; false when nothing changes. */
  go: (delta: number) => boolean;
  /** Replaces the whole stack with a single `name` entry. */
  reset: (name: string, params?: RouteParams) => boolean;
}

export interface RouterProps {
  /** Route name to screen component. Define screens outside render so their state survives re-renders. */
  routes: Record<string, RouteComponent>;
  /** Entry opened on first render. Defaults to the first key of `routes`. */
  initial?: string;
  /** Params for the initial entry. */
  initialParams?: RouteParams;
  /** Called after every stack change with the new location and stack. */
  onChange?: (location: RouteLocation, history: RouteHistorySnapshot) => void;
  /**
   * Keep previously visited screens mounted (hidden) so their state survives
   * back/forward. Default true; false renders only the active screen.
   */
  keepMounted?: boolean;
  /** Rendered instead of a screen when there are no routes or the active component is missing. */
  fallback?: HollowChild;
  id?: string;
  /** Style for the outer container (defaults to a growing column). */
  style?: Record<string, unknown>;
  /** Style applied to every screen wrapper. */
  screenStyle?: Record<string, unknown>;
}

interface HistoryState {
  entries: RouteLocation[];
  index: number;
}

const RouterContext = createContext<RouterApi | null>(null);

function hasRoute(routes: Record<string, RouteComponent>, name: string): boolean {
  if (typeof name !== "string" || name.length === 0) return false;
  if (!Object.prototype.hasOwnProperty.call(routes, name)) return false;
  return typeof routes[name] === "function";
}

function routeComponent(routes: Record<string, RouteComponent>, name: string): RouteComponent | null {
  return hasRoute(routes, name) ? routes[name] : null;
}

function copyParams(params?: RouteParams): RouteParams {
  const result: RouteParams = {};
  if (!params) return result;
  for (const key of Object.keys(params)) {
    const value = params[key];
    if (value !== undefined) result[key] = value;
  }
  return result;
}

function currentLocation(history: HistoryState): RouteLocation | null {
  if (history.entries.length === 0) return null;
  const index = Math.min(history.entries.length - 1, Math.max(0, history.index));
  return history.entries[index] ?? null;
}

function snapshot(history: HistoryState): RouteHistorySnapshot {
  return { entries: history.entries.slice(), index: history.index };
}

/**
 * Root of the navigation stack. Registers screens in `routes` and keeps a
 * history of visited entries; navigate with `useRouter()` or `RouterLink`.
 *
 * ```tsx
 * <Router routes={{ home: HomeScreen, details: DetailsScreen }} initial="home" />
 * ```
 */
export function Router(props: RouterProps) {
  const { routes, initial, initialParams, onChange, keepMounted = true, fallback, id, style, screenStyle } = props;
  const generatedId = useId();
  const containerId = id ?? generatedId + "-router";

  const routesRef = useRef(routes);
  routesRef.current = routes;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  // Keys only ever count up, so every push (and every replace) gets a fresh screen instance.
  const keyCounter = useRef(0);
  const nextKey = (): string => "r" + (++keyCounter.current);

  // The stack lives in a ref so push/back/forward calls made in the same tick
  // see each other synchronously; state mirrors it for rendering.
  const historyRef = useRef<HistoryState | null>(null);
  if (historyRef.current === null) {
    const entries: RouteLocation[] = [];
    const names = Object.keys(routes).filter((name) => hasRoute(routes, name));
    if (names.length > 0) {
      let name = names[0];
      if (initial !== undefined && !hasRoute(routes, initial)) {
        reportDiagnostic("warn", "router", 'Unknown initial route "' + initial + '"; opening "' + name + '".');
      } else if (initial !== undefined) {
        name = initial;
      }
      entries.push({ name, params: copyParams(initialParams), key: nextKey() });
    } else if (initial !== undefined) {
      reportDiagnostic("warn", "router", 'Unknown initial route "' + initial + '"; no routes are registered.');
    }
    historyRef.current = { entries, index: 0 };
  }
  const initialHistory = historyRef.current;
  const [history, setHistory] = useState<HistoryState>(initialHistory);

  // Applies a transition to the live stack, then mirrors it into state and onChange.
  const apply = useCallback((compute: (previous: HistoryState) => HistoryState | null): boolean => {
    const previous = historyRef.current;
    if (!previous) return false;
    const next = compute(previous);
    if (!next || next === previous) return false;
    historyRef.current = next;
    setHistory(next);
    const location = currentLocation(next);
    const listener = onChangeRef.current;
    if (location && listener) listener(location, snapshot(next));
    return true;
  }, []);

  const navigate = useCallback((name: string, params?: RouteParams, options?: RouterNavigateOptions): boolean => {
    if (!hasRoute(routesRef.current, name)) {
      reportDiagnostic("warn", "router", 'Unknown route "' + String(name) + '".');
      return false;
    }
    const replaceActive = Boolean(options && options.replace);
    return apply((previous) => {
      const entry: RouteLocation = { name, params: copyParams(params), key: nextKey() };
      if (previous.entries.length === 0) return { entries: [entry], index: 0 };
      if (replaceActive) {
        const entries = previous.entries.slice();
        const index = Math.min(entries.length - 1, Math.max(0, previous.index));
        entries[index] = entry;
        return { entries, index };
      }
      // Pushing after going back discards the forward entries.
      const entries = previous.entries.slice(0, previous.index + 1);
      entries.push(entry);
      return { entries, index: entries.length - 1 };
    });
  }, [apply]);

  const replace = useCallback(
    (name: string, params?: RouteParams): boolean => navigate(name, params, { replace: true }),
    [navigate]
  );

  const go = useCallback((delta: number): boolean => {
    if (typeof delta !== "number" || !Number.isFinite(delta)) return false;
    const steps = Math.trunc(delta);
    if (steps === 0) return false;
    return apply((previous) => {
      if (previous.entries.length === 0) return null;
      const index = Math.min(previous.entries.length - 1, Math.max(0, previous.index + steps));
      if (index === previous.index) return null;
      return { entries: previous.entries, index };
    });
  }, [apply]);

  const back = useCallback((): boolean => go(-1), [go]);
  const forward = useCallback((): boolean => go(1), [go]);

  const reset = useCallback((name: string, params?: RouteParams): boolean => {
    if (!hasRoute(routesRef.current, name)) {
      reportDiagnostic("warn", "router", 'Unknown route "' + String(name) + '".');
      return false;
    }
    return apply(() => ({ entries: [{ name, params: copyParams(params), key: nextKey() }], index: 0 }));
  }, [apply]);

  const api = useMemo<RouterApi>(() => {
    const location = currentLocation(history);
    return {
      location,
      name: location ? location.name : null,
      params: location ? { ...location.params } : {},
      history: snapshot(history),
      canGoBack: history.index > 0,
      canGoForward: history.index < history.entries.length - 1,
      hasRoute: (name: string) => hasRoute(routesRef.current, name),
      navigate,
      replace,
      back,
      forward,
      go,
      reset,
    };
  }, [history, navigate, replace, back, forward, go, reset]);

  const activeIndex = history.entries.length > 0
    ? Math.min(history.entries.length - 1, Math.max(0, history.index))
    : -1;
  const baseScreenStyle: Record<string, unknown> = { flexDirection: "column", flex: 1, ...(screenStyle ?? {}) };
  const screens: HollowChild[] = [];

  if (history.entries.length === 0) {
    if (fallback !== undefined && fallback !== null && fallback !== false) screens.push(fallback);
  } else {
    for (let index = 0; index < history.entries.length; index++) {
      const entry = history.entries[index];
      const active = index === activeIndex;
      if (!active && !keepMounted) continue;
      const component = routeComponent(routes, entry.name);
      let content: HollowChild = null;
      if (component) {
        content = jsx(
          component as unknown as HollowType,
          { name: entry.name, params: entry.params } as Record<string, unknown>
        );
      } else if (active) {
        reportDiagnostic("warn", "router", 'No component registered for route "' + entry.name + '".');
        if (fallback !== undefined && fallback !== null && fallback !== false) content = fallback;
      } else {
        continue;
      }
      screens.push(jsx("box", {
        id: containerId + "-screen-" + entry.key,
        style: active ? baseScreenStyle : { ...baseScreenStyle, display: "none" },
        children: content,
      } as Record<string, unknown>, entry.key));
    }
  }

  return (
    <RouterContext.Provider value={api}>
      <box id={containerId} style={{ flexDirection: "column", flex: 1, ...(style ?? {}) }}>
        {screens}
      </box>
    </RouterContext.Provider>
  );
}

export interface RouterLinkProps {
  /** Target route name. */
  to: string;
  params?: RouteParams;
  /** Replace the active history entry instead of pushing a new one. */
  replace?: boolean;
  disabled?: boolean;
  id?: string;
  style?: Record<string, unknown>;
  /** Extra style applied while this link points at the active route. */
  activeStyle?: Record<string, unknown>;
  children?: HollowChild;
}

/**
 * Focusable link that navigates on click, Enter or Space. Marks itself with
 * `aria-current="page"` while its `to` route is active.
 */
export function RouterLink(props: RouterLinkProps) {
  const { to, params, replace = false, disabled = false, id, style, activeStyle, children } = props;
  const router = useRouter();
  const generatedId = useId();
  const theme = useTheme();
  const active = router.name === to;
  const linkId = id ?? generatedId + "-link";
  const activate = () => {
    router.navigate(to, params, { replace });
  };
  return (
    <box
      id={linkId}
      role="link"
      focusable={!disabled}
      tabIndex={disabled ? undefined : 0}
      aria-current={active ? "page" : undefined}
      aria-disabled={disabled ? true : undefined}
      onClick={disabled ? undefined : activate}
      onKeyDown={(event: HollowKeyEvent) => {
        if (disabled || event.repeat) return;
        if (event.key === "Enter" || event.key === " ") activate();
      }}
      style={{
        flexDirection: "row",
        alignItems: "center",
        flex: "none",
        color: disabled ? "#a3a3a3" : theme.colors.foreground,
        cursor: disabled ? "default" : "pointer",
        ...(style ?? {}),
        ...(active && activeStyle ? activeStyle : {}),
      }}
    >
      {children}
    </box>
  );
}

/** Navigation object for the nearest Router. Must be called inside a Router. */
export function useRouter(): RouterApi {
  const router = useContext(RouterContext);
  if (!router) throw new Error("useRouter() must be called inside a <Router>.");
  return router;
}

/** The active location (name, params and key). Must be called inside a route screen. */
export function useRoute(): RouteLocation {
  const router = useRouter();
  if (!router.location) throw new Error("useRoute() requires an active route.");
  return router.location;
}

/** Params of the active route. Must be called inside a route screen. */
export function useParams<T extends RouteParams = RouteParams>(): T {
  return useRoute().params as T;
}
