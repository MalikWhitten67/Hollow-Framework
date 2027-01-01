import { useEffect, useId, useRef, useState } from "../hooks";
import { focusNodeById } from "../events";
import { getLayoutTree, type HollowNodeHandle, type Ref } from "../refs";
import { useTheme } from "../styling/theme";
import { Button } from "./primitives";

const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];
const MONTH_SHORT = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];
const WEEKDAY_LABELS = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];

const CELL_WIDTH = 34;
const CELL_HEIGHT = 32;
const GRID_GAP = 2;
const CALENDAR_WIDTH = CELL_WIDTH * 7 + GRID_GAP * 6; // 250px
const POPUP_PADDING = 12;
const POPUP_WIDTH = CALENDAR_WIDTH + POPUP_PADDING * 2 + 2; // 276px (includes 1px borders)

interface DateParts {
  year: number;
  month: number;
  day: number;
}

const pad2 = (value: number) => String(value).padStart(2, "0");

function parseDateParts(input: Date | string | undefined | null): DateParts | null {
  if (input === undefined || input === null) return null;
  if (input instanceof Date) {
    if (Number.isNaN(input.getTime())) return null;
    return { year: input.getFullYear(), month: input.getMonth() + 1, day: input.getDate() };
  }
  const match = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(input.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const check = new Date(year, month - 1, day);
  if (
    month < 1 || month > 12 || day < 1 ||
    check.getFullYear() !== year || check.getMonth() !== month - 1 || check.getDate() !== day
  ) return null;
  return { year, month, day };
}

function dateKey(parts: DateParts): string {
  return `${parts.year}-${pad2(parts.month)}-${pad2(parts.day)}`;
}

function compareParts(a: DateParts, b: DateParts): number {
  return (a.year - b.year) || (a.month - b.month) || (a.day - b.day);
}

/** Formats a YYYY-MM-DD value as e.g. "Dec 28, 2026" for the picker trigger. */
export function formatPickerDate(value: string): string | null {
  const parts = parseDateParts(value);
  if (!parts) return null;
  return `${MONTH_SHORT[parts.month - 1]} ${parts.day}, ${parts.year}`;
}

// ---------------------------------------------------------------------------
// Calendar
// ---------------------------------------------------------------------------

export interface CalendarProps {
  selected?: string;
  onSelect?: (value: string) => void;
  defaultMonth?: Date | string;
  minDate?: Date | string;
  maxDate?: Date | string;
  weekStartsOn?: number;
  onRequestClose?: () => void;
  disabled?: boolean;
  id?: string;
  style?: Record<string, unknown>;
}

/** Month grid in shadcn's style. Day cells have ids `<id>-day-YYYY-MM-DD`. */
export function Calendar({
  selected, onSelect, defaultMonth, minDate, maxDate, weekStartsOn = 0,
  onRequestClose, disabled = false, id, style,
}: CalendarProps) {
  const generatedId = useId();
  const calendarId = id ?? generatedId;
  const theme = useTheme();
  const colors = theme.colors;
  const selectedDate = parseDateParts(selected);
  const todayRaw = new Date();
  const today: DateParts = { year: todayRaw.getFullYear(), month: todayRaw.getMonth() + 1, day: todayRaw.getDate() };
  const defaultParts = parseDateParts(defaultMonth);
  const initial = selectedDate ?? defaultParts ?? today;
  const [month, setMonth] = useState(() => new Date(initial.year, initial.month - 1, 1));
  const pendingFocusRef = useRef<string | null>(null);
  const selectedMonthKey = selectedDate ? `${selectedDate.year}-${selectedDate.month}` : "";

  useEffect(() => {
    if (!selectedDate) return;
    if (month.getFullYear() === selectedDate.year && month.getMonth() === selectedDate.month - 1) return;
    setMonth(new Date(selectedDate.year, selectedDate.month - 1, 1));
  }, [selectedMonthKey]);

  // Focus a day after a month change driven by keyboard grid navigation.
  useEffect(() => {
    const pending = pendingFocusRef.current;
    if (!pending) return;
    pendingFocusRef.current = null;
    focusNodeById(getLayoutTree(), pending);
  }, [month]);

  const minParts = parseDateParts(minDate);
  const maxParts = parseDateParts(maxDate);
  const year = month.getFullYear();
  const monthIndex = month.getMonth();
  const monthNumber = year * 12 + monthIndex;
  const minMonth = minParts ? minParts.year * 12 + minParts.month - 1 : -Infinity;
  const maxMonth = maxParts ? maxParts.year * 12 + maxParts.month - 1 : Infinity;
  const canGoPrev = !disabled && monthNumber - 1 >= minMonth;
  const canGoNext = !disabled && monthNumber + 1 <= maxMonth;
  const weekStart = ((Math.trunc(weekStartsOn) % 7) + 7) % 7;
  const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
  const firstWeekday = (new Date(year, monthIndex, 1).getDay() - weekStart + 7) % 7;
  const cellCount = Math.ceil((firstWeekday + daysInMonth) / 7) * 7;
  const cells: Array<number | null> = Array.from({ length: cellCount }, (_, index) => {
    const day = index - firstWeekday + 1;
    return day > 0 && day <= daysInMonth ? day : null;
  });
  const weeks: Array<Array<number | null>> = [];
  for (let index = 0; index < cells.length; index += 7) weeks.push(cells.slice(index, index + 7));
  const weekdays = Array.from({ length: 7 }, (_, index) => WEEKDAY_LABELS[(weekStart + index) % 7]);

  const goMonth = (delta: number) => {
    if (disabled) return;
    const target = monthNumber + delta;
    if (target < minMonth || target > maxMonth) return;
    setMonth(new Date(year, monthIndex + delta, 1));
  };
  const dayAllowed = (parts: DateParts) => {
    if (disabled) return false;
    return (!minParts || compareParts(parts, minParts) >= 0) && (!maxParts || compareParts(parts, maxParts) <= 0);
  };
  // Roving tabindex: the selected day (or today / first allowed day) is the single tab stop.
  const inMonth = (parts: DateParts) => parts.year === year && parts.month === monthIndex + 1;
  let rovingDay = -1;
  if (selectedDate && inMonth(selectedDate) && dayAllowed(selectedDate)) rovingDay = selectedDate.day;
  else if (inMonth(today) && dayAllowed(today)) rovingDay = today.day;
  else {
    for (let day = 1; day <= daysInMonth; day++) {
      if (dayAllowed({ year, month: monthIndex + 1, day })) { rovingDay = day; break; }
    }
  }
  const focusDay = (target: DateParts) => {
    if (!dayAllowed(target)) return;
    const key = dateKey(target);
    if (inMonth(target)) {
      focusNodeById(getLayoutTree(), `${calendarId}-day-${key}`);
    } else {
      pendingFocusRef.current = `${calendarId}-day-${key}`;
      setMonth(new Date(target.year, target.month - 1, 1));
    }
  };
  const navigateDay = (fromKey: string, key: string) => {
    if (disabled) return;
    const from = parseDateParts(fromKey);
    if (!from) return;
    const base = new Date(from.year, from.month - 1, from.day);
    let target: Date;
    if (key === "ArrowLeft") target = new Date(from.year, from.month - 1, from.day - 1);
    else if (key === "ArrowRight") target = new Date(from.year, from.month - 1, from.day + 1);
    else if (key === "ArrowUp") target = new Date(from.year, from.month - 1, from.day - 7);
    else if (key === "ArrowDown") target = new Date(from.year, from.month - 1, from.day + 7);
    else if (key === "Home") target = new Date(from.year, from.month - 1, from.day - ((base.getDay() - weekStart + 7) % 7));
    else if (key === "End") target = new Date(from.year, from.month - 1, from.day + (6 - ((base.getDay() - weekStart + 7) % 7)));
    else if (key === "PageUp") target = new Date(from.year, from.month - 2, from.day);
    else if (key === "PageDown") target = new Date(from.year, from.month, from.day);
    else return;
    focusDay({ year: target.getFullYear(), month: target.getMonth() + 1, day: target.getDate() });
  };

  const navStyle = (enabled: boolean): Record<string, unknown> => ({
    width: 28,
    height: 28,
    flex: "none",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 6,
    borderWidth: 1,
    borderColor: colors.border,
    background: colors.background,
    opacity: enabled ? 1 : 0.45,
    cursor: enabled ? "pointer" : "default",
  });

  return (
    <column
      id={`${calendarId}-calendar`}
      style={{ flexDirection: "column", gap: 8, width: CALENDAR_WIDTH, flex: "none", ...(style ?? {}) }}
    >
      <row style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, width: CALENDAR_WIDTH }}>
        <box
          id={`${calendarId}-prev`}
          role="button"
          aria-label="Previous month"
          aria-disabled={!canGoPrev}
          focusable={canGoPrev}
          tabIndex={canGoPrev ? 0 : -1}
          onClick={canGoPrev ? () => goMonth(-1) : undefined}
          onKeyDown={(event: any) => {
            if (event.key === "Escape") { onRequestClose?.(); return; }
            if (canGoPrev && !event.repeat && (event.key === "Enter" || event.key === " ")) goMonth(-1);
          }}
          style={navStyle(canGoPrev)}
        >
          <text style={{ fontSize: 13, color: canGoPrev ? colors.foreground : colors.mutedForeground }}>{"<"}</text>
        </box>
        <text
          id={`${calendarId}-month`}
          style={{ flex: 1, fontSize: 13, fontWeight: 500, color: colors.foreground, textAlign: "center" }}
        >
          {`${MONTH_NAMES[monthIndex]} ${year}`}
        </text>
        <box
          id={`${calendarId}-next`}
          role="button"
          aria-label="Next month"
          aria-disabled={!canGoNext}
          focusable={canGoNext}
          tabIndex={canGoNext ? 0 : -1}
          onClick={canGoNext ? () => goMonth(1) : undefined}
          onKeyDown={(event: any) => {
            if (event.key === "Escape") { onRequestClose?.(); return; }
            if (canGoNext && !event.repeat && (event.key === "Enter" || event.key === " ")) goMonth(1);
          }}
          style={navStyle(canGoNext)}
        >
          <text style={{ fontSize: 13, color: canGoNext ? colors.foreground : colors.mutedForeground }}>{">"}</text>
        </box>
      </row>

      <row style={{ flexDirection: "row", gap: GRID_GAP, width: CALENDAR_WIDTH }}>
        {weekdays.map((label) => (
          <box
            key={label}
            style={{
              width: CELL_WIDTH,
              height: 22,
              flex: "none",
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <text style={{ fontSize: 11, fontWeight: 500, color: colors.mutedForeground }}>{label}</text>
          </box>
        ))}
      </row>

      <column
        role="grid"
        aria-label={`${MONTH_NAMES[monthIndex]} ${year}`}
        style={{ flexDirection: "column", gap: GRID_GAP, width: CALENDAR_WIDTH }}
      >
        {weeks.map((week, weekIndex) => (
          <row key={weekIndex} role="row" style={{ flexDirection: "row", gap: GRID_GAP, width: CALENDAR_WIDTH }}>
            {week.map((day, dayIndex) => {
              if (day === null) {
                return <box key={`blank-${dayIndex}`} style={{ width: CELL_WIDTH, height: CELL_HEIGHT, flex: "none" }} />;
              }
              const parts: DateParts = { year, month: monthIndex + 1, day };
              const key = dateKey(parts);
              return (
                <CalendarDay
                  key={key}
                  id={`${calendarId}-day-${key}`}
                  value={key}
                  day={day}
                  selected={selectedDate !== null && dateKey(selectedDate) === key}
                  today={dateKey(today) === key}
                  disabled={!dayAllowed(parts)}
                  tabIndex={!dayAllowed(parts) ? -1 : day === rovingDay ? 0 : -1}
                  onNavigate={(keyName) => navigateDay(key, keyName)}
                  onRequestClose={onRequestClose}
                  onSelect={() => { if (onSelect) onSelect(key); }}
                />
              );
            })}
          </row>
        ))}
      </column>
    </column>
  );
}

function CalendarDay({
  id, value, day, selected, today, disabled, tabIndex, onSelect, onNavigate, onRequestClose,
}: {
  id: string;
  value: string;
  day: number;
  selected: boolean;
  today: boolean;
  disabled: boolean;
  tabIndex: number;
  onSelect: () => void;
  onNavigate: (key: string) => void;
  onRequestClose?: () => void;
}) {
  const theme = useTheme();
  const colors = theme.colors;
  const [focused, setFocused] = useState(false);

  const background = selected
    ? colors.primary
    : today
      ? colors.muted
      : "transparent";

  const color = selected
    ? colors.primaryForeground
    : disabled
      ? colors.mutedForeground
      : colors.foreground;

  const borderColor = focused && !disabled
    ? colors.ring
    : selected
      ? colors.primary
      : "transparent";

  return (
    <box
      id={id}
      role="gridcell"
      aria-label={value}
      aria-selected={selected}
      aria-disabled={disabled}
      focusable={!disabled}
      tabIndex={disabled ? -1 : tabIndex}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      onClick={disabled ? undefined : onSelect}
      onKeyDown={(event: any) => {
        if (event.repeat) return;
        if (!disabled && (event.key === "Enter" || event.key === " ")) onSelect();
        else if (event.key === "Escape") onRequestClose?.();
        else if (!disabled && (event.key === "ArrowLeft" || event.key === "ArrowRight" || event.key === "ArrowUp" || event.key === "ArrowDown" || event.key === "Home" || event.key === "End" || event.key === "PageUp" || event.key === "PageDown")) onNavigate(event.key);
      }}
      style={{
        width: CELL_WIDTH,
        height: CELL_HEIGHT,
        flex: "none",
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        borderRadius: 6,
        borderWidth: 1,
        borderColor,
        background,
        opacity: disabled ? 0.45 : 1,
        cursor: disabled ? "default" : "pointer",
      }}
    >
      <text style={{ fontSize: 13, fontWeight: selected || today ? 600 : 400, color, textAlign: "center" }}>
        {day}
      </text>
    </box>
  );
}

// ---------------------------------------------------------------------------
// DatePicker
// ---------------------------------------------------------------------------

export interface DatePickerProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  width?: number;
  minDate?: Date | string;
  maxDate?: Date | string;
  weekStartsOn?: number;
  id?: string;
  ref?: Ref<HollowNodeHandle>;
  style?: Record<string, unknown>;
  triggerStyle?: Record<string, unknown>;
  popupStyle?: Record<string, unknown>;
}

/** Date field with a floating calendar popup, styled after shadcn's Date Picker. */
export function DatePicker({
  value, onChange, placeholder = "Pick a date", disabled = false, width = 210,
  minDate, maxDate, weekStartsOn = 0, id, ref, style, triggerStyle, popupStyle,
}: DatePickerProps) {
  const generatedId = useId();
  const pickerId = id ?? generatedId;
  const theme = useTheme();
  const colors = theme.colors;
  const [open, setOpen] = useState(false);
  const formatted = formatPickerDate(value);
  const selectedDate = parseDateParts(value);

  return (
    <column style={{ position: "relative", flexDirection: "column", gap: 0, width, ...(style ?? {}) }}>
      <Button
        ref={ref}
        id={pickerId}
        variant="outline"
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        onKeyDown={(event: any) => { if (event.key === "Escape" && open) setOpen(false); }}
        style={{
          width,
          justifyContent: "space-between",
          paddingX: 12,
          ...(open ? { borderColor: colors.ring } : {}),
          ...(triggerStyle ?? {}),
        }}
      >
        <row style={{ flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <text
            style={{
              flex: 1,
              fontSize: 13,
              color: disabled ? colors.mutedForeground : formatted ? colors.foreground : colors.mutedForeground,
              textAlign: "left",
            }}
          >
            {formatted ?? placeholder}
          </text>
          <text style={{ flex: "none", fontSize: 10, color: colors.mutedForeground }}>{open ? "^" : "v"}</text>
        </row>
      </Button>

      {open && !disabled ? (
        <column
          id={`${pickerId}-popup`}
          role="dialog"
          aria-label="Choose date"
          style={{
            position: "absolute",
            left: 0,
            top: 42,
            zIndex: 1200,
            width: POPUP_WIDTH,
            flexDirection: "column",
            gap: 0,
            padding: POPUP_PADDING,
            borderRadius: theme.radius.xl,
            background: colors.popover,
            borderWidth: 1,
            borderColor: colors.border,
            boxShadow: "0 4px 16px rgba(0, 0, 0, 0.08)",
            ...(popupStyle ?? {}),
          }}
        >
          <Calendar
            id={pickerId}
            selected={selectedDate ? dateKey(selectedDate) : undefined}
            minDate={minDate}
            maxDate={maxDate}
            weekStartsOn={weekStartsOn}
            onRequestClose={() => setOpen(false)}
            onSelect={(next) => {
              onChange(next);
              setOpen(false);
            }}
          />
        </column>
      ) : null}
    </column>
  );
}
