import { useId, useImperativeHandle, useRef } from "../hooks";
import { getScrollContainerY, setScrollContainerY } from "../scroll";
import type { HollowChild } from "../jsx-runtime";
import type { Ref } from "../refs";

export interface ScrollHandle {
  scrollTo(y: number): void;
  scrollBy(delta: number): void;
  getScrollOffset(): number;
}

export interface ScrollViewProps {
  children?: HollowChild;
  width?: number;
  height?: number;
  horizontal?: boolean;
  id?: string;
  /** Receives the scroll handle: scrollTo(y), scrollBy(delta), getScrollOffset(). */
  ref?: Ref<ScrollHandle>;
  /** Older object-ref spelling of ref, kept for compatibility. */
  scrollRef?: { current: ScrollHandle | null };
  contentContainerStyle?: Record<string, unknown>;
  style?: Record<string, unknown>;
}

export function ScrollView({
  children, width, height, horizontal = false, id, ref, scrollRef,
  contentContainerStyle, style,
}: ScrollViewProps) {
  const generatedId = useId();
  const scrollId = id ?? generatedId;
  const nativeId = `hollow-scroll:${scrollId}`;
  const nativeIdRef = useRef(nativeId);
  nativeIdRef.current = nativeId;
  const handle = useRef<ScrollHandle | null>(null);
  if (!handle.current) {
    handle.current = {
      scrollTo: value => setScrollContainerY(nativeIdRef.current, value),
      scrollBy: value => setScrollContainerY(nativeIdRef.current, getScrollContainerY(nativeIdRef.current) + value),
      getScrollOffset: () => getScrollContainerY(nativeIdRef.current),
    };
  }
  useImperativeHandle(ref, () => handle.current!, []);
  useImperativeHandle(scrollRef, () => handle.current!, []);
  return (
    <column
      id={scrollId}
      style={{
        width, height, overflow: "auto",
        flexDirection: horizontal ? "row" : "column",
        ...(style ?? {}),
      }}
    >
      <column style={{ flexDirection: horizontal ? "row" : "column", ...(contentContainerStyle ?? {}) }}>
        {children}
      </column>
    </column>
  );
}

export interface VirtualizedListProps<T> {
  data: T[];
  renderItem: (item: T, index: number) => HollowChild;
  itemHeight: number;
  height: number;
  width?: number;
  id?: string;
  overscan?: number;
  keyExtractor?: (item: T, index: number) => string | number;
  style?: Record<string, unknown>;
  /** Receives the underlying ScrollView handle. */
  ref?: Ref<ScrollHandle>;
  /** Older object-ref spelling of ref, kept for compatibility. */
  scrollRef?: { current: ScrollHandle | null };
}

/** Fixed-height virtualized list: only visible rows plus overscan are rendered. */
export function VirtualizedList<T>({
  data, renderItem, itemHeight, height, width, id, overscan = 4,
  keyExtractor, style, ref, scrollRef,
}: VirtualizedListProps<T>) {
  const generatedId = useId();
  const listId = id ?? generatedId;
  const nativeId = `hollow-scroll:${listId}`;
  const offset = getScrollContainerY(nativeId);
  const first = Math.max(0, Math.floor(offset / itemHeight) - overscan);
  const last = Math.min(data.length, Math.ceil((offset + height) / itemHeight) + overscan);
  const rows: HollowChild[] = [];
  for (let index = first; index < last; index++) {
    const key = keyExtractor?.(data[index], index) ?? index;
    rows.push(
      <box
        key={key}
        style={{ position: "absolute", left: 0, top: index * itemHeight, height: itemHeight, right: 0 }}
      >
        {renderItem(data[index], index)}
      </box>,
    );
  }
  return (
    <ScrollView id={listId} width={width} height={height} ref={ref} scrollRef={scrollRef} style={{ ...(style ?? {}) }}>
      <column style={{ position: "relative", height: Math.max(0, data.length * itemHeight), width: width ?? undefined }}>
        {rows}
      </column>
    </ScrollView>
  );
}
