import { createContext } from "../jsx-runtime";
import type { HollowChild } from "../jsx-runtime";
import { useContext, useId, useRef, useState } from "../hooks";
import { focusNodeById } from "../events";
import { getLayoutTree } from "../refs";
import { useTheme } from "../styling/theme";

// ---------------------------------------------------------------------------
// Tabs (compound: Tabs / TabsList / TabsTrigger / TabsContent)
// ---------------------------------------------------------------------------

interface TabRegistryEntry { value: string; disabled: boolean; id: string }

interface TabsContextValue {
  value: string;
  setValue: (value: string) => void;
  idPrefix: string;
  /** Trigger order for the current render (reset by Tabs, filled by TabsTrigger). */
  tabs: TabRegistryEntry[];
}

const TabsContext = createContext<TabsContextValue | null>(null);

export interface TabsProps {
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  children?: HollowChild;
  id?: string;
  style?: Record<string, unknown>;
  listStyle?: Record<string, unknown>;
}

/** Root of the compound tabs component; wrap TabsList and TabsContent inside. */
export function Tabs({ value, defaultValue = "", onValueChange, children, id, style }: TabsProps) {
  const generatedId = useId();
  const idPrefix = id ?? generatedId;
  const [internalValue, setInternalValue] = useState(defaultValue);
  const active = value ?? internalValue;
  const tabsRef = useRef<TabRegistryEntry[]>([]);
  tabsRef.current = [];
  const setValue = (next: string) => {
    if (next === active) return;
    if (value === undefined) setInternalValue(next);
    onValueChange?.(next);
  };
  return (
    <TabsContext.Provider value={{ value: active, setValue, idPrefix, tabs: tabsRef.current }}>
      <column style={{ flexDirection: "column", gap: 12, ...(style ?? {}) }}>
        {children}
      </column>
    </TabsContext.Provider>
  );
}

export function TabsList({ children, id, style }: { children?: HollowChild; id?: string; style?: Record<string, unknown> }) {
  const theme = useTheme();
  return (
    <row
      id={id}
      role="tablist"
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 2,
        padding: 3,
        borderRadius: theme.radius.lg,
        background: theme.colors.muted,
        alignSelf: "flex-start",
        flex: "none",
        ...(style ?? {}),
      }}
    >
      {children}
    </row>
  );
}

export interface TabsTriggerProps {
  value: string;
  children?: HollowChild;
  disabled?: boolean;
  id?: string;
  style?: Record<string, unknown>;
}

export function TabsTrigger({ value, children, disabled = false, id, style }: TabsTriggerProps) {
  const generatedId = useId();
  const ctx = useContext(TabsContext);
  const theme = useTheme();
  const colors = theme.colors;
  const [focused, setFocused] = useState(false);
  if (!ctx) return null;
  const triggerId = id ?? `${ctx.idPrefix}-trigger-${value}`;
  const registered = ctx.tabs.find((tab) => tab.value === value);
  if (registered) registered.disabled = disabled;
  else ctx.tabs.push({ value, disabled, id: triggerId });
  const selected = ctx.value === value;
  return (
    <box
      id={triggerId}
      role="tab"
      aria-disabled={disabled || undefined}
      disabled={disabled || undefined}
      focusable={!disabled}
      tabIndex={disabled ? -1 : selected ? 0 : -1}
      aria-selected={selected}
      aria-controls={`${ctx.idPrefix}-content-${value}`}
      onClick={disabled ? undefined : () => ctx.setValue(value)}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      onKeyDown={(event: any) => {
        if (disabled) return;
        if (!event.repeat && (event.key === "Enter" || event.key === " ")) { ctx.setValue(value); return; }
        const enabled = ctx.tabs.filter((tab) => !tab.disabled);
        if (enabled.length === 0) return;
        const position = enabled.findIndex((tab) => tab.value === value);
        let next: TabRegistryEntry | undefined;
        if (event.key === "Home") next = enabled[0];
        else if (event.key === "End") next = enabled[enabled.length - 1];
        else if (event.key === "ArrowRight" || event.key === "ArrowDown") next = enabled[(Math.max(position, 0) + 1) % enabled.length];
        else if (event.key === "ArrowLeft" || event.key === "ArrowUp") next = enabled[(position <= 0 ? enabled.length : position) - 1];
        if (!next) return;
        ctx.setValue(next.value);
        focusNodeById(getLayoutTree(), next.id);
      }}
      style={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        flex: "none",
        paddingX: 10, 
        borderRadius: theme.radius.lg,
        borderWidth: 1,
        borderColor: selected ? colors.border : focused ? colors.ring : "transparent",
        background: selected ? colors.background : "transparent",
        color: disabled ? "#a3a3a3" : selected ? colors.foreground : colors.mutedForeground,
        fontSize: 13,
        fontWeight: 500,
        cursor: disabled ? "default" : "pointer",
        ...(style ?? {}),
      }}
    >
      {children}
    </box>
  );
}

export function TabsContent({
  value, children, id, style,
}: { value: string; children?: HollowChild; id?: string; style?: Record<string, unknown> }) {
  const ctx = useContext(TabsContext);
  const theme = useTheme();
  if (!ctx || ctx.value !== value) return null;
  return (
    <column
      id={id ?? `${ctx.idPrefix}-content-${value}`}
      role="tabpanel"
      style={{ flexDirection: "column", gap: 10, color: theme.colors.foreground, ...(style ?? {}) }}
    >
      {children}
    </column>
  );
}

// ---------------------------------------------------------------------------
// Accordion
// ---------------------------------------------------------------------------

export interface AccordionItem {
  value: string;
  title: HollowChild;
  content: HollowChild;
  disabled?: boolean;
}

export interface AccordionProps {
  items: AccordionItem[];
  type?: "single" | "multiple";
  value?: string | string[];
  defaultValue?: string | string[];
  onValueChange?: (value: string | string[]) => void;
  collapsible?: boolean;
  id?: string;
  style?: Record<string, unknown>;
}

export function Accordion({
  items, type = "single", value, defaultValue, onValueChange, collapsible = true, id, style,
}: AccordionProps) {
  const generatedId = useId();
  const rootId = id ?? generatedId;
  const theme = useTheme();
  const colors = theme.colors;
  const toArray = (input: string | string[] | undefined): string[] => {
    if (input === undefined) return [];
    return Array.isArray(input) ? input : [input];
  };
  const [internal, setInternal] = useState<string[]>(() => toArray(defaultValue));
  const activeValues = value !== undefined ? toArray(value) : internal;

  const commit = (next: string[]) => {
    if (value === undefined) setInternal(next);
    onValueChange?.(type === "multiple" ? next : (next[0] ?? ""));
  };
  const toggle = (item: string) => {
    const open = activeValues.includes(item);
    if (type === "multiple") {
      commit(open ? activeValues.filter((entry) => entry !== item) : [...activeValues, item]);
      return;
    }
    if (open) {
      if (collapsible) commit([]);
    } else {
      commit([item]);
    }
  };

  return (
    <column
      id={rootId}
      style={{
        flexDirection: "column",
        gap: 0,
        borderRadius: theme.radius.lg,
        borderWidth: 1,
        borderColor: colors.border,
        background: colors.card,
        overflow: "hidden",
        ...(style ?? {}),
      }}
    >
      {items.map((item, index) => {
        const open = activeValues.includes(item.value) && !item.disabled;
        return (
          <column key={item.value} style={{ flexDirection: "column", gap: 0 }}>
            {index > 0 ? <box style={{ height: 1, flex: "none", background: colors.border }} /> : null}
            <AccordionRow
              item={item}
              open={open}
              type={type}
              triggerId={`${rootId}-trigger-${item.value}`}
              contentId={`${rootId}-content-${item.value}`}
              onToggle={() => { if (!item.disabled) toggle(item.value); }}
            />
          </column>
        );
      })}
    </column>
  );
}

function AccordionRow({
  item, open, triggerId, contentId, onToggle,
}: {
  item: AccordionItem;
  open: boolean;
  type: "single" | "multiple";
  triggerId: string;
  contentId: string;
  onToggle: () => void;
}) {
  const theme = useTheme();
  const colors = theme.colors;
  const [focused, setFocused] = useState(false);
  const disabled = !!item.disabled;
  return (
    <column style={{ flexDirection: "column", gap: 0 }}>
      <row
        id={triggerId}
        role="button"
        aria-expanded={open}
        aria-controls={contentId}
        aria-disabled={disabled}
        focusable={!disabled}
        tabIndex={disabled ? -1 : 0}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onClick={disabled ? undefined : onToggle}
        onKeyDown={(event: any) => {
          if (!disabled && !event.repeat && (event.key === "Enter" || event.key === " ")) onToggle();
        }}
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
          paddingX: 14,
          paddingY: 12,
          borderWidth: 1,
          borderColor: focused && !disabled ? colors.ring : "transparent",
          background: colors.card,
          cursor: disabled ? "default" : "pointer",
        }}
      >
        {typeof item.title === "string" || typeof item.title === "number" ? (
          <text style={{ flex: 1, fontSize: 13, fontWeight: 500, color: disabled ? "#a3a3a3" : colors.foreground }}>
            {item.title}
          </text>
        ) : (
          <box style={{ flex: 1 }}>{item.title}</box>
        )}
        <text style={{ flex: "none", fontSize: 10, color: disabled ? "#a3a3a3" : colors.mutedForeground }}>
          {open ? "^" : "v"}
        </text>
      </row>
      {open ? (
        <column
          id={contentId}
          role="region"
          style={{ flexDirection: "column", gap: 6, paddingX: 14, paddingBottom: 14 }}
        >
          {typeof item.content === "string" || typeof item.content === "number" ? (
            <text style={{ fontSize: 13, color: colors.mutedForeground }}>{item.content}</text>
          ) : item.content}
        </column>
      ) : null}
    </column>
  );
}

// ---------------------------------------------------------------------------
// Breadcrumb
// ---------------------------------------------------------------------------

export interface BreadcrumbItem {
  label: string;
  onClick?: () => void;
  current?: boolean;
}

export interface BreadcrumbProps {
  items: BreadcrumbItem[];
  separator?: string;
  id?: string;
  style?: Record<string, unknown>;
}

/**
 * Direct text children keep the row's intrinsic width measurement intact (a row
 * sized with flex:none only measures direct text children, not nested boxes).
 */
export function Breadcrumb({ items, separator = "/", id, style }: BreadcrumbProps) {
  const theme = useTheme();
  const colors = theme.colors;
  const nodes: HollowChild[] = [];
  items.forEach((item, index) => {
    if (index > 0) {
      nodes.push(
        <text key={`crumb-sep-${index}`} style={{ flex: "none", fontSize: 12, color: colors.mutedForeground }}>
          {separator}
        </text>
      );
    }
    if (item.onClick && !item.current) {
      nodes.push(
        <text
          key={`crumb-${index}`}
          role="link"
          focusable
          tabIndex={0}
          onClick={item.onClick}
          onKeyDown={(event: any) => {
            if (!event.repeat && (event.key === "Enter" || event.key === " ")) item.onClick?.();
          }}
          style={{ flex: "none", fontSize: 12, color: colors.mutedForeground, cursor: "pointer" }}
        >
          {item.label}
        </text>
      );
    } else {
      nodes.push(
        <text
          key={`crumb-${index}`}
          style={{ flex: "none", fontSize: 12, color: item.current ? colors.foreground : colors.mutedForeground }}
        >
          {item.label}
        </text>
      );
    }
  });
  return (
    <row
      id={id}
      role="navigation"
      aria-label="Breadcrumb"
      style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: "none", ...(style ?? {}) }}
    >
      {nodes}
    </row>
  );
}
