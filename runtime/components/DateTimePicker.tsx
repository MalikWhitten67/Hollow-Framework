import { useEffect, useId, useRef, useState } from "../hooks";
import type { HollowChild } from "../jsx-runtime";
import { focusNodeById } from "../events";
import { getLayoutTree, type HollowNodeHandle, type Ref } from "../refs";
import { TextInput } from "./TextInput";
import { useTheme } from "../styling/theme";

export interface DateTimePickerProps {
  value: string;
  onChange: (value: string) => void;
  mode?: "date" | "time" | "datetime";
  label?: HollowChild;
  disabled?: boolean;
  style?: Record<string, unknown>;
  id?: string;
  placeholder?: string;
  triggerLabel?: HollowChild;
  weekStartsOn?: number;
  weekdayLabels?: string[];
  formatMonth?: (year: number, monthIndex: number) => string;
  formatDate?: (year: number, monthIndex: number, day: number) => string;
  minuteStep?: number;
  minDate?: Date | string;
  maxDate?: Date | string;
  /** Display the time selector in 12-hour or 24-hour format. Defaults to 24-hour. */
  timeFormat?: "12h" | "24h";
  labelStyle?: Record<string, unknown>;
  triggerStyle?: Record<string, unknown>;
  popupStyle?: Record<string, unknown>;
  headerStyle?: Record<string, unknown>;
  weekdayStyle?: Record<string, unknown>;
  dayStyle?: Record<string, unknown>;
  selectedDayStyle?: Record<string, unknown>;
  todayStyle?: Record<string, unknown>;
  footerStyle?: Record<string, unknown>;
}

const WEEKDAY_DEFAULTS = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];
const pad2 = (n: number) => String(n).padStart(2, "0");
interface DateParts { year: number; month: number; day: number; }
interface TimeParts { hours: number; minutes: number; }

function parseDateValue(input: Date | string | undefined): DateParts | null {
  if (input === undefined) return null;
  if (input instanceof Date) {
    if (Number.isNaN(input.getTime())) return null;
    return { year: input.getFullYear(), month: input.getMonth() + 1, day: input.getDate() };
  }
  const match = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(input.trim());
  if (!match) return null;
  const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
  const check = new Date(year, month - 1, day);
  if (month < 1 || month > 12 || day < 1 || check.getFullYear() !== year || check.getMonth() !== month - 1 || check.getDate() !== day) return null;
  return { year, month, day };
}
function compareDateParts(a: DateParts, b: DateParts): number {
  return (a.year - b.year) || (a.month - b.month) || (a.day - b.day);
}
function parseTimeValue(value: string): TimeParts | null {
  const match = /(?:^|[T\s])(\d{1,2}):(\d{2})/.exec(value);
  if (!match) return null;
  const hours = Number(match[1]), minutes = Number(match[2]);
  return hours <= 23 && minutes <= 59 ? { hours, minutes } : null;
}
function formatTimePart(hours: number, minutes: number): string {
  return `${pad2(hours)}:${pad2(minutes)}`;
}
function dateKey(p: DateParts): string { return `${p.year}-${pad2(p.month)}-${pad2(p.day)}`; }
function addDays(date: Date, amount: number): Date {
  const next = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  next.setDate(next.getDate() + amount);
  return next;
}

export function DateTimePicker({
  value, onChange, mode = "datetime", label, disabled = false, style,
  id, placeholder, triggerLabel, weekStartsOn = 0, weekdayLabels, formatMonth, formatDate,
  minuteStep = 5, minDate, maxDate, timeFormat = "24h",
  labelStyle, triggerStyle, popupStyle, headerStyle, weekdayStyle,
  dayStyle, selectedDayStyle, todayStyle, footerStyle,
}: DateTimePickerProps) {
  const generatedId = useId();
  const pickerId = id ?? generatedId;
  const theme = useTheme();
  const colors = theme.colors;
  const POPUP_DEFAULT_STYLE: Record<string, unknown> = {
    position: "absolute", left: 0, top: 64, zIndex: 1200, width: 330,
    gap: 13, padding: 16, borderRadius: theme.radius.xl, background: colors.popover,
    borderWidth: 1, borderColor: colors.border, cursor: "default",
  };
  const DAY_CELL_DEFAULT_STYLE: Record<string, unknown> = {
    width: 38, height: 36, alignItems: "center", justifyContent: "center",
    textAlign: "center", borderRadius: theme.radius.md, borderWidth: 1,
    borderColor: colors.border, background: colors.background, color: colors.foreground,
    fontSize: 13, fontWeight: 500, cursor: "pointer",
  };
  const DAY_CELL_DISABLED_STYLE: Record<string, unknown> = {
    background: colors.muted, borderColor: colors.border, color: colors.mutedForeground, cursor: "default",
  };
  const DAY_CELL_TODAY_STYLE: Record<string, unknown> = {
    background: colors.accent, borderColor: colors.ring, color: colors.accentForeground, fontWeight: 700,
  };
  const DAY_CELL_SELECTED_STYLE: Record<string, unknown> = {
    background: colors.primary, borderColor: colors.primary, color: colors.primaryForeground, fontWeight: 700,
  };
  const NAV_STYLE: Record<string, unknown> = {
    width: 32, height: 30, alignItems: "center", justifyContent: "center",
    borderRadius: theme.radius.sm, borderWidth: 1, background: colors.background, borderColor: colors.border,
    color: colors.foreground, fontSize: 16, fontWeight: 700, textAlign: "center", cursor: "pointer",
  };
  const [open, setOpen] = useState(false);
  const [triggerFocused, setTriggerFocused] = useState(false);
  const selectedDate = parseDateValue(value);
  const selectedTime = parseTimeValue(value);
  const hours = selectedTime?.hours ?? 12;
  const minutes = selectedTime?.minutes ?? 0;
  const now = new Date();
  const today: DateParts = { year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate() };
  const minParts = parseDateValue(minDate);
  const maxParts = parseDateValue(maxDate);
  const minMonth = minParts ? minParts.year * 12 + minParts.month - 1 : -Infinity;
  const maxMonth = maxParts ? maxParts.year * 12 + maxParts.month - 1 : Infinity;
  const [month, setMonth] = useState(() => selectedDate
    ? new Date(selectedDate.year, selectedDate.month - 1, 1)
    : new Date(now.getFullYear(), now.getMonth(), 1));
  const selectedMonthKey = selectedDate ? `${selectedDate.year}-${selectedDate.month}` : "";

  useEffect(() => {
    if (!selectedDate) return;
    if (month.getFullYear() === selectedDate.year && month.getMonth() === selectedDate.month - 1) return;
    setMonth(new Date(selectedDate.year, selectedDate.month - 1, 1));
  }, [selectedMonthKey]);
  const pendingDayFocusRef = useRef<string | null>(null);
  useEffect(() => {
    const pending = pendingDayFocusRef.current;
    if (!pending) return;
    pendingDayFocusRef.current = null;
    focusNodeById(getLayoutTree(), pending);
  }, [month]);

  const year = month.getFullYear();
  const monthIndex = month.getMonth();
  const monthNumber = year * 12 + monthIndex;
  const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
  const weekStart = ((Math.trunc(weekStartsOn) % 7) + 7) % 7;
  const firstWeekday = (new Date(year, monthIndex, 1).getDay() - weekStart + 7) % 7;
  const cellCount = Math.ceil((firstWeekday + daysInMonth) / 7) * 7;
  const cells: Array<number | null> = Array.from({ length: cellCount }, (_, i) => {
    const day = i - firstWeekday + 1;
    return day > 0 && day <= daysInMonth ? day : null;
  });
  const weeks: Array<Array<number | null>> = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
  const headings = weekdayLabels ?? WEEKDAY_DEFAULTS;
  const weekdays = Array.from({ length: 7 }, (_, i) => headings[(weekStart + i) % 7] ?? WEEKDAY_DEFAULTS[(weekStart + i) % 7]);
  const step = Number.isFinite(minuteStep) && minuteStep > 0 ? Math.max(1, Math.round(minuteStep)) : 5;
  const monthHeading = formatMonth ? formatMonth(year, monthIndex) : month.toLocaleString("en-US", { month: "long", year: "numeric" });
  const emitDate = (y: number, m: number, d: number) => formatDate ? formatDate(y, m, d) : `${y}-${pad2(m + 1)}-${pad2(d)}`;
  const showCalendar = mode !== "time";
  const showTime = mode !== "date";
  const canGoPrev = monthNumber - 1 >= minMonth;
  const canGoNext = monthNumber + 1 <= maxMonth;
  const dateIsAllowed = (p: DateParts) => (!minParts || compareDateParts(p, minParts) >= 0) && (!maxParts || compareDateParts(p, maxParts) <= 0);
  const inDisplayedMonth = (p: DateParts) => p.year === year && p.month === monthIndex + 1;
  let rovingDay = -1;
  if (selectedDate && inDisplayedMonth(selectedDate) && dateIsAllowed(selectedDate)) rovingDay = selectedDate.day;
  else if (inDisplayedMonth(today) && dateIsAllowed(today)) rovingDay = today.day;
  else {
    for (let d = 1; d <= daysInMonth; d++) if (dateIsAllowed({ year, month: monthIndex + 1, day: d })) { rovingDay = d; break; }
  }
  const navigateDay = (fromKey: string, key: string) => {
    const from = parseDateValue(fromKey);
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
    const parts = { year: target.getFullYear(), month: target.getMonth() + 1, day: target.getDate() };
    if (!dateIsAllowed(parts)) return;
    const nodeId = `${pickerId}-day-${dateKey(parts)}`;
    if (inDisplayedMonth(parts)) focusNodeById(getLayoutTree(), nodeId);
    else {
      pendingDayFocusRef.current = nodeId;
      setMonth(new Date(parts.year, parts.month - 1, 1));
    }
  };

  const emitDateTime = (date: DateParts, h: number, m: number) => onChange(`${emitDate(date.year, date.month - 1, date.day)} ${formatTimePart(h, m)}`);
  const applyTime = (h: number, m: number) => {
    if (mode === "time") onChange(formatTimePart(h, m));
    else emitDateTime(selectedDate ?? today, h, m);
  };
  const changeTime = (dh: number, dm: number) => {
    const total = Math.max(0, Math.min(1439, hours * 60 + minutes + dh * 60 + dm));
    applyTime(Math.floor(total / 60), total % 60);
  };
  const pickDay = (day: number) => {
    const picked = { year, month: monthIndex + 1, day };
    if (!dateIsAllowed(picked)) return;
    const dateText = emitDate(year, monthIndex, day);
    if (mode === "date") { onChange(dateText); setOpen(false); }
    else emitDateTime(picked, hours, minutes);
  };
  const selectDate = (date: Date) => {
    const parts = { year: date.getFullYear(), month: date.getMonth() + 1, day: date.getDate() };
    if (!dateIsAllowed(parts)) return;
    setMonth(new Date(parts.year, parts.month - 1, 1));
    if (mode === "date") { onChange(emitDate(parts.year, parts.month - 1, parts.day)); setOpen(false); }
    else emitDateTime(parts, hours, minutes);
  };
  const selectNow = () => {
    const current = new Date();
    if (mode === "time") onChange(formatTimePart(current.getHours(), current.getMinutes()));
    else {
      const parts = { year: current.getFullYear(), month: current.getMonth() + 1, day: current.getDate() };
      if (!dateIsAllowed(parts)) return;
      setMonth(new Date(parts.year, parts.month - 1, 1));
      if (mode === "date") onChange(emitDate(parts.year, parts.month - 1, parts.day));
      else emitDateTime(parts, current.getHours(), current.getMinutes());
    }
    setOpen(false);
  };
  const selectToday = () => selectDate(new Date(today.year, today.month - 1, today.day));
  const selectTomorrow = () => selectDate(addDays(now, 1));
  const goMonth = (delta: number) => {
    const target = monthNumber + delta;
    if (target < minMonth || target > maxMonth) return;
    setMonth(new Date(year, monthIndex + delta, 1));
  };
  const actionStyle = (primary = false): Record<string, unknown> => ({
    paddingX: 12, paddingY: 8, borderRadius: theme.radius.md, borderWidth: 1,
    background: primary ? colors.primary : colors.background,
    borderColor: primary ? colors.primary : colors.border,
    color: primary ? colors.primaryForeground : colors.foreground, fontSize: 12, fontWeight: 700, textAlign: "center", cursor: "pointer",
  });
  const action = (suffix: string, text: string, handler: () => void, primary = false) => (
    <box key={suffix} id={`${pickerId}-${suffix}`} role="button" focusable tabIndex={0} onClick={handler}
      onKeyDown={(event: any) => { if (!event.repeat && (event.key === "Enter" || event.key === " ")) handler(); }}
      style={actionStyle(primary)}>{text}</box>
  );
  const stepButton = (suffix: string, text: string, dh: number, dm: number) => (
    <box key={suffix} id={`${pickerId}-${suffix}`} role="button" aria-label={`${suffix.startsWith("hour") ? "Hour" : "Minute"} ${suffix.endsWith("up") ? "increase" : "decrease"}`} focusable tabIndex={0}
      onClick={() => changeTime(dh, dm)}
      onKeyDown={(event: any) => { if (!event.repeat && (event.key === "Enter" || event.key === " ")) changeTime(dh, dm); }}
      style={{ width: 58, height: 30, alignItems: "center", justifyContent: "center", borderRadius: theme.radius.sm,
        borderWidth: 1, background: colors.background, borderColor: colors.border, color: colors.foreground, fontSize: 15, fontWeight: 700, cursor: "pointer" }}>{text}</box>
  );
  const displayHour = timeFormat === "12h" ? (hours % 12 || 12) : hours;
  const meridiem = hours >= 12 ? "PM" : "AM";
  const placeholderText = placeholder ?? (mode === "date" ? "YYYY-MM-DD" : mode === "time" ? "HH:MM" : "YYYY-MM-DD HH:MM");
  const triggerText = triggerLabel !== undefined ? triggerLabel : mode === "time" ? "Time" : "Calendar";

  return <column style={{ position: "relative", flexDirection: "column", gap: 6, ...(style ?? {}) }}>
    {label !== undefined ? <text id={`${pickerId}-label`} style={{ fontSize: 12, fontWeight: 650, color: colors.mutedForeground, ...(labelStyle ?? {}) }}>{label}</text> : null}
    <row style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      <TextInput value={value} onChange={onChange} placeholder={placeholderText} disabled={disabled} id={`${pickerId}-input`} width={205} />
      <box id={`${pickerId}-trigger`} role="button" aria-haspopup="dialog" aria-expanded={open}
        aria-labelledby={label !== undefined && triggerLabel === undefined ? `${pickerId}-label` : undefined}
        aria-disabled={disabled || undefined} disabled={disabled || undefined}
        focusable={!disabled} tabIndex={disabled ? -1 : 0}
        onFocus={() => setTriggerFocused(true)} onBlur={() => setTriggerFocused(false)}
        onClick={disabled ? undefined : () => setOpen(!open)}
        onKeyDown={(event: any) => {
          if (disabled || event.repeat) return;
          if (event.key === "Enter" || event.key === " ") setOpen(!open);
          else if (event.key === "Escape" && open) setOpen(false);
        }}
        style={{ paddingX: 13, paddingY: 10, borderRadius: theme.radius.md, borderWidth: 1,
          background: disabled ? colors.muted : open ? colors.accent : colors.background,
          borderColor: disabled ? colors.border : open || triggerFocused ? colors.ring : colors.input,
          color: disabled ? colors.mutedForeground : open ? colors.accentForeground : colors.foreground, fontSize: 12, fontWeight: 700,
          textAlign: "center", cursor: disabled ? "default" : "pointer", ...(triggerStyle ?? {}) }}>{triggerText}</box>
    </row>
    {open && !disabled ? <column id={`${pickerId}-popup`} role="dialog"
      aria-label={mode === "date" ? "Choose date" : mode === "time" ? "Choose time" : "Choose date and time"}
      style={{ ...POPUP_DEFAULT_STYLE, ...(popupStyle ?? {}) }}>
      <box style={{ height: 3, borderRadius: 3, backgroundGradient: { from: colors.primary, to: colors.ring, direction: "horizontal" } }} />
      {showCalendar ? <>
        <row id={`${pickerId}-header`} style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, ...(headerStyle ?? {}) }}>
          <box id={`${pickerId}-prev`} role="button" aria-label="Previous month" aria-disabled={!canGoPrev}
            focusable={canGoPrev} tabIndex={canGoPrev ? 0 : -1}
            onClick={canGoPrev ? () => goMonth(-1) : undefined}
            onKeyDown={(event: any) => {
              if (event.key === "Escape") { setOpen(false); return; }
              if (canGoPrev && !event.repeat && (event.key === "Enter" || event.key === " ")) goMonth(-1);
            }}
            style={{ ...NAV_STYLE, opacity: canGoPrev ? 1 : 0.35 }}>‹</box>
          <column style={{ flex: 1, alignItems: "center", gap: 2 }}>
            <text id={`${pickerId}-month`} style={{ color: colors.foreground, fontSize: 15, fontWeight: 750, textAlign: "center" }}>{monthHeading}</text>
            <text style={{ color: colors.mutedForeground, fontSize: 10 }}>SELECT A DATE</text>
          </column>
          <box id={`${pickerId}-next`} role="button" aria-label="Next month" aria-disabled={!canGoNext}
            focusable={canGoNext} tabIndex={canGoNext ? 0 : -1}
            onClick={canGoNext ? () => goMonth(1) : undefined}
            onKeyDown={(event: any) => {
              if (event.key === "Escape") { setOpen(false); return; }
              if (canGoNext && !event.repeat && (event.key === "Enter" || event.key === " ")) goMonth(1);
            }}
            style={{ ...NAV_STYLE, opacity: canGoNext ? 1 : 0.35 }}>›</box>
        </row>
        <row id={`${pickerId}-weekdays`} style={{ flexDirection: "row", justifyContent: "space-between", ...(weekdayStyle ?? {}) }}>
          {weekdays.map((day, i) => <text key={i} style={{ width: 38, fontSize: 10, fontWeight: 700, textAlign: "center", color: colors.mutedForeground }}>{day}</text>)}
        </row>
        <column role="grid" aria-label={monthHeading} style={{ flexDirection: "column", gap: 4 }}>
          {weeks.map((week, wi) => <row key={wi} role="row" style={{ flexDirection: "row", justifyContent: "space-between" }}>
            {week.map((day, ci) => {
              if (day === null) return <box key={`empty-${ci}`} style={{ width: 38, height: 36 }} />;
              const parts = { year, month: monthIndex + 1, day };
              const allowed = dateIsAllowed(parts);
              const selected = !!selectedDate && selectedDate.year === year && selectedDate.month === monthIndex + 1 && selectedDate.day === day;
              const isToday = today.year === year && today.month === monthIndex + 1 && today.day === day;
              const cellStyle = !allowed ? { ...DAY_CELL_DEFAULT_STYLE, ...DAY_CELL_DISABLED_STYLE }
                : { ...DAY_CELL_DEFAULT_STYLE, ...(dayStyle ?? {}), ...(isToday ? { ...DAY_CELL_TODAY_STYLE, ...(todayStyle ?? {}) } : {}), ...(selected ? { ...DAY_CELL_SELECTED_STYLE, ...(selectedDayStyle ?? {}) } : {}) };
              return <box key={`day-${day}`} id={`${pickerId}-day-${dateKey(parts)}`} role="gridcell"
                aria-label={dateKey(parts)} aria-selected={selected} aria-disabled={!allowed}
                focusable={allowed} tabIndex={allowed && day === rovingDay ? 0 : -1}
                onClick={allowed ? () => pickDay(day) : undefined}
                onKeyDown={allowed ? (event: any) => {
                  if (event.repeat) return;
                  if (event.key === "Enter" || event.key === " ") pickDay(day);
                  else if (event.key === "Escape") setOpen(false);
                  else navigateDay(dateKey(parts), event.key);
                } : undefined}
                style={cellStyle}>{day}</box>;
            })}
          </row>)}
        </column>
      </> : null}
      {showTime ? <>
        <box style={{ height: 1, background: colors.border }} />
        <row style={{ alignItems: "center", justifyContent: "space-between" }}>
          <column style={{ gap: 2 }}>
            <text style={{ color: colors.foreground, fontSize: 12, fontWeight: 700 }}>Time</text>
            <text style={{ color: colors.mutedForeground, fontSize: 10 }}>CHOOSE A TIME</text>
          </column>
          <text id={`${pickerId}-time`} style={{ color: colors.primary, fontSize: 12, fontWeight: 700 }}>{timeFormat === "12h" ? `${pad2(displayHour)}:${pad2(minutes)} ${meridiem}` : formatTimePart(hours, minutes)}</text>
        </row>
        <row style={{ flexDirection: "row", justifyContent: "center", alignItems: "center", gap: 9 }}>
          <column style={{ alignItems: "center", gap: 5 }}>
            <text style={{ fontSize: 9, fontWeight: 700, color: colors.mutedForeground }}>HOUR</text>
            {stepButton("hour-up", "＋", 1, 0)}
            <text id={`${pickerId}-hour`} style={{ width: 58, fontSize: 25, fontWeight: 750, textAlign: "center", color: colors.foreground }}>{pad2(displayHour)}</text>
            {stepButton("hour-down", "－", -1, 0)}
          </column>
          <text style={{ color: colors.mutedForeground, fontSize: 24, fontWeight: 700 }}>:</text>
          <column style={{ alignItems: "center", gap: 5 }}>
            <text style={{ fontSize: 9, fontWeight: 700, color: colors.mutedForeground }}>MINUTE</text>
            {stepButton("minute-up", "＋", 0, step)}
            <text id={`${pickerId}-minute`} style={{ width: 58, fontSize: 25, fontWeight: 750, textAlign: "center", color: colors.foreground }}>{pad2(minutes)}</text>
            {stepButton("minute-down", "－", 0, -step)}
          </column>
          {timeFormat === "12h" ? <column style={{ gap: 5, justifyContent: "center" }}>
            {(["AM", "PM"] as const).map(period => <box key={period} role="button" aria-label={period} aria-pressed={meridiem === period} focusable tabIndex={0}
              onClick={() => { const next = period === "PM" ? (hours % 12) + 12 : hours % 12; applyTime(next, minutes); }}
              onKeyDown={(event: any) => {
                if (!event.repeat && (event.key === "Enter" || event.key === " ")) { const next = period === "PM" ? (hours % 12) + 12 : hours % 12; applyTime(next, minutes); }
              }}
              style={{ paddingX: 10, paddingY: 8, borderRadius: theme.radius.sm, borderWidth: 1,
                background: meridiem === period ? colors.primary : colors.background,
                borderColor: meridiem === period ? colors.primary : colors.border,
                color: meridiem === period ? colors.primaryForeground : colors.mutedForeground, fontSize: 11, fontWeight: 700, cursor: "pointer" }}>{period}</box>)}
          </column> : null}
        </row>
      </> : null}
      <box style={{ height: 1, background: colors.border }} />
      <row style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {showCalendar ? action("today", "Today", selectToday) : null}
        {showCalendar ? action("tomorrow", "Tomorrow", selectTomorrow) : null}
        {showTime ? action("now", "Now", selectNow) : null}
        {value ? action("clear", "Clear", () => { onChange(""); setOpen(false); }) : null}
      </row>
      <row id={`${pickerId}-footer`} style={{ flexDirection: "row", justifyContent: "flex-end", gap: 7, ...(footerStyle ?? {}) }}>
        {action("close", "Cancel", () => setOpen(false))}
        {action("done", "Done", () => setOpen(false), true)}
      </row>
    </column> : null}
  </column>;
}
