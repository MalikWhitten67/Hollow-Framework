/*
 * Hollow component reference data.
 *
 * This is the single source of truth for components.html. To refresh the site
 * after a major change, update this file (add/edit entries), then check
 * index.html and guides.html for anything that needs the same update.
 *
 * Entry shape:
 *   id        unique anchor id (lowercase, dashes) -> components.html#<id>
 *   name      display name
 *   kind      "component" | "hook" | "function" | "module"
 *   category  one of HOLLOW_CATEGORIES[].id
 *   summary   one or two sentences, plain text (inline <code> allowed)
 *   imports   names imported from "@vaderjs/hollow" (empty = no import needed)
 *   props     [{ name, type, default, description }] (default "-" when none)
 *   example   TSX / TS source shown in the code block
 *   preview   static HTML mockup (approximate rendering of the default theme),
 *             or "" / omitted when a visual mockup would not help
 *   notes     extra bullet points (strings, inline <code> allowed)
 *
 * Everything in `summary` and `notes` is rendered as HTML, so escape < > &.
 * Everything in `example` and prop fields is inserted as text.
 */

window.HOLLOW_CATEGORIES = [
  { id: "layout", name: "Layout & containers", blurb: "Columns, rows, text, scrolling lists and resizable panes." },
  { id: "primitives", name: "Primitives", blurb: "Buttons, badges, cards, alerts, avatars and styled text inputs." },
  { id: "forms", name: "Forms & inputs", blurb: "Form controls, validation with useForm, and semantic fields." },
  { id: "overlays", name: "Overlays", blurb: "Dialogs, alert dialogs, popovers, dropdown/context menus, menubars and tooltips that float above content." },
  { id: "navigation", name: "Navigation", blurb: "Tabs, accordions, breadcrumbs and an in-app router." },
  { id: "data", name: "Data display", blurb: "Tables and data grids with aligned columns and row selection." },
  { id: "pickers", name: "Pickers", blurb: "Calendar, date picker and date-time picker." },
  { id: "media", name: "Media", blurb: "Audio, video and fullscreen playback." },
  { id: "motion", name: "Motion & gestures", blurb: "Paint-stage animation, transitions, drag/pan/pinch and reduced-motion preferences." },
  { id: "utilities", name: "Utilities & theming", blurb: "Theme, storage, platform dialogs, responsive hooks, error handling and dev tools." },
];

window.HOLLOW_COMPONENTS = [
  /* ------------------------------------------------------------------ */
  /* Layout & containers                                                 */
  /* ------------------------------------------------------------------ */
  {
    id: "column-row-text",
    name: "Column, Row, Text",
    kind: "component",
    category: "layout",
    summary: "Convenience wrappers around the host <code>&lt;column&gt;</code>, <code>&lt;row&gt;</code> and <code>&lt;text&gt;</code> elements with a numeric <code>gap</code> and <code>padding</code>.",
    imports: ["Column", "Row", "Text"],
    props: [
      { name: "children", type: "HollowChild", default: "-", description: "Content of the container or text." },
      { name: "gap", type: "number", default: "0", description: "Space between children in pixels." },
      { name: "padding", type: "number", default: "-", description: "Inner padding in pixels." },
      { name: "width", type: "number", default: "-", description: "Fixed width in pixels." },
      { name: "height", type: "number", default: "-", description: "Fixed height in pixels." },
      { name: "className", type: "string", default: "-", description: "CSS class name(s) matched by stylesheets." },
      { name: "attributes", type: "Record<string, string | number | boolean>", default: "-", description: "Extra attributes forwarded to the host element." },
      { name: "style", type: "Record<string, unknown>", default: "-", description: "Inline style overrides (merged last)." },
    ],
    example: `import { Column, Row, Text } from "@vaderjs/hollow";

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <Column gap={4} padding={12} style={{ borderWidth: 1, borderColor: "#e5e5e5", borderRadius: 10 }}>
      <Text style={{ color: "#737373", fontSize: 12 }}>{label}</Text>
      <Text style={{ fontWeight: 700, fontSize: 20 }}>{value}</Text>
    </Column>
  );
}

export function Stats() {
  return (
    <Row gap={12}>
      <Stat label="Open tasks" value="12" />
      <Stat label="Done this week" value="34" />
    </Row>
  );
}`,
    preview: `<div class="pv-row">
  <div class="pv-card" style="width:150px">
    <div class="pv-card-desc">Open tasks</div>
    <div style="font-size:1.4rem;font-weight:700;letter-spacing:-.02em">12</div>
  </div>
  <div class="pv-card" style="width:150px">
    <div class="pv-card-desc">Done this week</div>
    <div style="font-size:1.4rem;font-weight:700;letter-spacing:-.02em">34</div>
  </div>
</div>`,
    notes: [
      "<code>Row</code> lays children out horizontally, <code>Column</code> vertically. Both accept inline <code>style</code>, class names, or plain CSS rules.",
      "For flex weights, alignment and wrapping, use the host elements directly or add a <code>style</code> such as <code>{ flex: 1 }</code> or <code>{ flexDirection: \"row\" }</code>.",
    ],
  },
  {
    id: "host-elements",
    name: "Host elements (JSX intrinsics)",
    kind: "module",
    category: "layout",
    summary: "The primitive elements every Hollow app is built from: <code>&lt;box&gt;</code>, <code>&lt;row&gt;</code>, <code>&lt;column&gt;</code>, <code>&lt;text&gt;</code>, <code>&lt;p&gt;</code> and <code>&lt;img&gt;</code>. They take inline style objects, <code>class</code>/<code>className</code>, ids and event handlers.",
    imports: [],
    props: [
      { name: "<box>", type: "element", default: "-", description: "Generic rectangle container. Accepts any inline style, id, className, onClick, onMouseEnter/Leave, onKeyDown, role and aria-* attributes." },
      { name: "<row>", type: "element", default: "-", description: "Horizontal flex container (flexDirection: row)." },
      { name: "<column>", type: "element", default: "-", description: "Vertical flex container (flexDirection: column)." },
      { name: "<text>", type: "element", default: "-", description: "Single-line text node painted with the native text command." },
      { name: "<p>", type: "element", default: "-", description: "Paragraph text that wraps across lines." },
      { name: "<img>", type: "element", default: "-", description: "Image element. Prefer <Image> for source resolution (bundled, data, remote URLs)." },
      { name: "style", type: "Record<string, unknown>", default: "-", description: "Inline layout and paint style: flexDirection, gap, padding, width, height, background, color, borderWidth, borderRadius, fontSize, fontWeight, opacity, transform, boxShadow..." },
      { name: "className", type: "string", default: "-", description: "Matches class selectors in stylesheets passed to the window." },
    ],
    example: `// Intrinsic elements need no import. Give any box a press handler,
// a style and an accessible role:
function Pill({ label, onPress }: { label: string; onPress: () => void }) {
  const [hovered, setHovered] = useState(false);
  return (
    <box
      role="button"
      onClick={onPress}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{
        paddingX: 10,
        paddingY: 3,
        borderRadius: 999,
        background: hovered ? "#e0e7ff" : "#eef2ff",
        color: "#3730a3",
        fontSize: 12,
        fontWeight: 600,
        flexDirection: "row",
        alignItems: "center",
        flex: "none",
      }}
    >
      <text>{label}</text>
    </box>
  );
}`,
    preview: `<div class="pv-row">
  <span class="pv-badge" style="background:#eef2ff;color:#3730a3">box + text</span>
  <span class="pv-badge secondary">row</span>
  <span class="pv-badge outline">column</span>
  <span class="pv-kbd">p</span>
</div>`,
    notes: [
      "Layout follows a flexbox model: <code>flexDirection</code>, <code>gap</code>, <code>flex</code>, <code>alignItems</code>, <code>justifyContent</code>, <code>padding</code>, <code>margin</code>, <code>position</code> and <code>overflow</code> behave like their CSS counterparts.",
      "Text styling: <code>fontSize</code>, <code>fontWeight</code>, <code>color</code>, <code>textAlign</code>, <code>whiteSpace</code> (<code>normal</code>, <code>nowrap</code>, <code>pre</code>, <code>pre-wrap</code>, <code>pre-line</code>) and <code>textOverflow</code> (<code>ellipsis</code>).",
      "Stylesheets passed to the window can target elements with CSS selectors by <code>className</code> or id, including <code>:hover</code> states and <code>@media</code> queries.",
    ],
  },
  {
    id: "divider",
    name: "Divider",
    kind: "component",
    category: "layout",
    summary: "A hairline rule for separating groups of content.",
    imports: ["Divider"],
    props: [
      { name: "color", type: "string", default: "theme border", description: "Line colour." },
      { name: "thickness", type: "number", default: "1", description: "Line thickness in pixels." },
      { name: "style", type: "Record<string, unknown>", default: "-", description: "Inline style overrides." },
    ],
    example: `<Column gap={12}>
  <Text>Above the line</Text>
  <Divider />
  <Text>Below the line</Text>
</Column>`,
    preview: `<div class="pv-col">
  <span style="font-family:var(--font-sans);font-size:.82rem;color:#0a0a0a">Above the line</span>
  <div class="pv-sep"></div>
  <span style="font-family:var(--font-sans);font-size:.82rem;color:#0a0a0a">Below the line</span>
</div>`,
    notes: [
      "For layout-only separators inside a row, <code>Separator</code> from the primitives set is a vertically-stretchable alternative.",
    ],
  },
  {
    id: "scroll-view",
    name: "ScrollView",
    kind: "component",
    category: "layout",
    summary: "A bounded viewport that scrolls its content vertically (or horizontally), with an imperative handle for programmatic scrolling.",
    imports: ["ScrollView"],
    props: [
      { name: "children", type: "HollowChild", default: "-", description: "Scrollable content." },
      { name: "width", type: "number", default: "fill parent", description: "Viewport width in pixels." },
      { name: "height", type: "number", default: "fill parent", description: "Viewport height in pixels. Set this so content can overflow." },
      { name: "horizontal", type: "boolean", default: "false", description: "Scroll sideways instead of vertically." },
      { name: "ref", type: "Ref<ScrollHandle>", default: "-", description: "Receives scrollTo(y), scrollBy(delta) and getScrollOffset()." },
      { name: "scrollRef", type: "{ current: ScrollHandle | null }", default: "-", description: "Legacy object-ref spelling of ref." },
      { name: "contentContainerStyle", type: "Record<string, unknown>", default: "-", description: "Style for the inner content wrapper." },
      { name: "style", type: "Record<string, unknown>", default: "-", description: "Style for the outer viewport." },
    ],
    example: `import { useRef } from "@vaderjs/hollow";
import { Button, Column, ScrollView, Text, type ScrollHandle } from "@vaderjs/hollow";

function Log() {
  const scroll = useRef<ScrollHandle>(null);
  return (
    <Column gap={8}>
      <ScrollView ref={scroll} width={320} height={180}>
        <Column gap={6}>
          {Array.from({ length: 40 }, (_, i) => (
            <Text key={i}>Line {i + 1}</Text>
          ))}
        </Column>
      </ScrollView>
      <Button size="sm" onClick={() => scroll.current?.scrollBy(120)}>
        Scroll down
      </Button>
    </Column>
  );
}`,
    preview: `<div style="width:250px;height:118px;border:1px solid #e5e5e5;border-radius:8px;background:#fff;overflow:hidden;position:relative;font-family:var(--font-sans);font-size:.78rem;color:#0a0a0a">
  <div style="position:absolute;top:0;left:0;right:8px;bottom:0;padding:10px 12px;display:flex;flex-direction:column;gap:9px">
    <span>Line 1</span><span>Line 2</span><span>Line 3</span><span>Line 4</span>
  </div>
  <div style="position:absolute;top:6px;right:3px;width:5px;height:46px;border-radius:99px;background:#d4d4d4"></div>
</div>`,
    notes: [
      "Give <code>ScrollView</code> a fixed <code>height</code> (or place it in a bounded parent) so the content can overflow and scroll with the wheel or trackpad.",
      "Most apps can simply let the window itself scroll: overflowing children of the root column are covered by the window scrollbar automatically.",
    ],
  },
  {
    id: "virtualized-list",
    name: "VirtualizedList",
    kind: "component",
    category: "layout",
    summary: "Renders only the rows visible in a fixed-height viewport, so long lists (thousands of rows) stay fast.",
    imports: ["VirtualizedList"],
    props: [
      { name: "data", type: "T[]", default: "-", description: "Rows to display." },
      { name: "renderItem", type: "(item: T, index: number) => HollowChild", default: "-", description: "Renders one row. Keep the row height equal to itemHeight." },
      { name: "itemHeight", type: "number", default: "-", description: "Fixed row height in pixels." },
      { name: "height", type: "number", default: "-", description: "Viewport height in pixels." },
      { name: "width", type: "number", default: "fill parent", description: "Viewport width in pixels." },
      { name: "overscan", type: "number", default: "auto", description: "Extra rows rendered above and below the viewport." },
      { name: "keyExtractor", type: "(item: T, index: number) => string | number", default: "index", description: "Stable key for each row." },
      { name: "ref", type: "Ref<ScrollHandle>", default: "-", description: "Receives the underlying ScrollView handle." },
    ],
    example: `<VirtualizedList
  data={rows}
  itemHeight={32}
  height={320}
  width={420}
  keyExtractor={(row) => row.id}
  renderItem={(row) => (
    <Row style={{ alignItems: "center", height: 32, paddingX: 10 }}>
      <Text>{row.name}</Text>
    </Row>
  )}
/>`,
    preview: `<div style="width:260px;border:1px solid #e5e5e5;border-radius:8px;background:#fff;overflow:hidden;font-family:var(--font-sans);font-size:.78rem;color:#0a0a0a">
  <div style="display:flex;justify-content:space-between;padding:7px 12px;border-bottom:1px solid #f0f0f0"><span>Row 1</span><span style="color:#737373">32px</span></div>
  <div style="display:flex;justify-content:space-between;padding:7px 12px;border-bottom:1px solid #f0f0f0"><span>Row 2</span><span style="color:#737373">32px</span></div>
  <div style="display:flex;justify-content:space-between;padding:7px 12px;border-bottom:1px solid #f0f0f0"><span>Row 3</span><span style="color:#737373">32px</span></div>
  <div style="display:flex;justify-content:space-between;padding:7px 12px;color:#737373"><span>...</span><span>10,000 rows</span></div>
</div>`,
    notes: [
      "Rows must be a fixed <code>itemHeight</code>; only the visible window plus overscan is rendered.",
    ],
  },
  {
    id: "split-pane",
    name: "SplitPane",
    kind: "component",
    category: "layout",
    summary: "Two panes separated by a draggable, keyboard-focusable handle. Use it for sidebars, editors and preview panes.",
    imports: ["SplitPane"],
    props: [
      { name: "direction", type: "\"horizontal\" | \"vertical\"", default: "\"horizontal\"", description: "Horizontal puts panes side by side behind a vertical handle; vertical stacks them." },
      { name: "size", type: "number", default: "-", description: "Controlled size of the primary (first) pane in pixels." },
      { name: "defaultSize", type: "number", default: "240", description: "Initial primary size when uncontrolled." },
      { name: "minSize", type: "number", default: "80", description: "Smallest primary pane size." },
      { name: "maxSize", type: "number", default: "-", description: "Largest primary pane size. The container and secondary minimum still apply." },
      { name: "minSecondarySize", type: "number", default: "80", description: "Smallest size the secondary pane keeps." },
      { name: "onResize", type: "(size: number) => void", default: "-", description: "Called with the clamped size whenever a drag or key press changes it." },
      { name: "handleSize", type: "number", default: "6", description: "Thickness of the drag handle in pixels." },
      { name: "keyboardStep", type: "number", default: "16", description: "Pixels moved per arrow key press; Shift multiplies it by 4." },
      { name: "disabled", type: "boolean", default: "false", description: "Disables dragging and keyboard resizing." },
      { name: "primary / secondary", type: "HollowChild", default: "-", description: "Content of the first (sized) and second (filling) pane." },
      { name: "primaryStyle / secondaryStyle / handleStyle / style", type: "Record<string, unknown>", default: "-", description: "Style overrides for each part." },
      { name: "handleLabel", type: "string", default: "\"Resize panes\"", description: "Accessible label for the handle (role separator)." },
      { name: "id", type: "string", default: "generated", description: "Id prefix; the handle is <id>-handle." },
    ],
    example: `const [size, setSize] = useState(240);

<SplitPane
  style={{ height: 360 }}
  size={size}
  onResize={setSize}
  minSize={160}
  maxSize={420}
  primary={<Sidebar />}
  secondary={<Editor />}
/>`,
    preview: `<div style="display:flex;width:100%;max-width:380px;height:104px;border:1px solid #e5e5e5;border-radius:10px;overflow:hidden;background:#fff;font-family:var(--font-sans);font-size:.76rem">
  <div style="width:34%;background:#fafafa;border-right:1px solid #e5e5e5;padding:10px;color:#737373">Sidebar</div>
  <div style="width:6px;background:#e5e5e5;display:grid;place-items:center"><span style="width:2px;height:26px;border-radius:99px;background:#a3a3a3"></span></div>
  <div style="flex:1;padding:10px;color:#0a0a0a;font-weight:550">Editor</div>
</div>`,
    notes: [
      "Focus the handle with Tab and resize with the arrow keys: Right/Down grows the primary pane, Left/Up shrinks it, Shift moves in steps of 4×, Home and End jump to the limits.",
      "The primary pane is fixed-width (<code>flex: none</code>) and the secondary pane fills the rest; both clamp to the container size only after the first layout pass.",
    ],
  },

  /* ------------------------------------------------------------------ */
  /* Primitives                                                          */
  /* ------------------------------------------------------------------ */
  {
    id: "button",
    name: "Button",
    kind: "component",
    category: "primitives",
    summary: "Themed, focusable, keyboard-activatable button with six variants and seven sizes.",
    imports: ["Button"],
    props: [
      { name: "children", type: "HollowChild", default: "-", description: "Button label or content." },
      { name: "onClick", type: "() => void", default: "-", description: "Called on click, Enter or Space." },
      { name: "variant", type: "\"default\" | \"outline\" | \"secondary\" | \"ghost\" | \"destructive\" | \"link\"", default: "\"default\"", description: "Visual style." },
      { name: "size", type: "\"default\" | \"xs\" | \"sm\" | \"lg\" | \"icon\" | \"icon-sm\" | \"icon-lg\"", default: "\"default\"", description: "Height, padding and font size." },
      { name: "disabled", type: "boolean", default: "false", description: "Disables interaction and dims the button." },
      { name: "ref", type: "Ref<HollowNodeHandle>", default: "-", description: "Receives the host node handle (focus, blur, rect)." },
      { name: "onFocus / onBlur / onKeyDown", type: "handlers", default: "-", description: "Extra focus and key handlers." },
      { name: "id", type: "string", default: "generated", description: "Element id." },
      { name: "style", type: "Record<string, unknown>", default: "-", description: "Inline style overrides." },
    ],
    example: `<Row gap={8}>
  <Button onClick={() => save()}>Save changes</Button>
  <Button variant="outline">Cancel</Button>
  <Button variant="secondary" size="sm">Duplicate</Button>
  <Button variant="ghost">Skip</Button>
  <Button variant="destructive" size="sm">Delete</Button>
  <Button variant="outline" disabled>Disabled</Button>
</Row>`,
    preview: `<div class="pv-row">
  <span class="pv-btn default">Save changes</span>
  <span class="pv-btn outline">Cancel</span>
  <span class="pv-btn secondary">Secondary</span>
  <span class="pv-btn ghost">Ghost</span>
  <span class="pv-btn destructive">Delete</span>
  <span class="pv-btn outline disabled">Disabled</span>
</div>`,
    notes: [
      "The <code>icon</code>, <code>icon-sm</code> and <code>icon-lg</code> sizes are square and meant for a single glyph.",
      "<code>buttonVariants({ variant, size })</code> returns the same style object if you need button styling on another element.",
    ],
  },
  {
    id: "badge",
    name: "Badge",
    kind: "component",
    category: "primitives",
    summary: "A small status pill with four variants.",
    imports: ["Badge"],
    props: [
      { name: "children", type: "HollowChild", default: "-", description: "Badge text." },
      { name: "variant", type: "\"default\" | \"secondary\" | \"destructive\" | \"outline\"", default: "\"default\"", description: "Colour treatment." },
      { name: "id", type: "string", default: "generated", description: "Element id." },
      { name: "style", type: "Record<string, unknown>", default: "-", description: "Inline style overrides." },
    ],
    example: `<Row gap={6}>
  <Badge>New</Badge>
  <Badge variant="secondary">Draft</Badge>
  <Badge variant="outline">v0.1.0</Badge>
  <Badge variant="destructive">Overdue</Badge>
</Row>`,
    preview: `<div class="pv-row">
  <span class="pv-badge default">New</span>
  <span class="pv-badge secondary">Draft</span>
  <span class="pv-badge outline">v0.1.0</span>
  <span class="pv-badge destructive">Overdue</span>
</div>`,
    notes: [
      "<code>badgeVariants({ variant })</code> exposes the style object for custom badges.",
    ],
  },
  {
    id: "card",
    name: "Card",
    kind: "component",
    category: "primitives",
    summary: "A bordered, rounded surface with matching header, title, description, action, content and footer sections.",
    imports: ["Card", "CardHeader", "CardTitle", "CardDescription", "CardAction", "CardContent", "CardFooter"],
    props: [
      { name: "size", type: "\"default\" | \"sm\"", default: "\"default\"", description: "Base spacing: 16px for default, 12px for sm." },
      { name: "padding", type: "boolean | number", default: "size spacing", description: "Legacy override: true = size spacing, false = 0, or a px value." },
      { name: "gap", type: "number", default: "size spacing", description: "Legacy gap override in pixels." },
      { name: "children", type: "HollowChild", default: "-", description: "Card sections (CardHeader, CardContent, CardFooter...)." },
      { name: "id", type: "string", default: "generated", description: "Element id." },
      { name: "style", type: "Record<string, unknown>", default: "-", description: "Inline style overrides." },
    ],
    example: `<Card style={{ width: 320 }}>
  <CardHeader>
    <CardTitle>Team plan</CardTitle>
    <CardDescription>Everything you need to ship desktop apps.</CardDescription>
    <CardAction>
      <Badge variant="secondary">Active</Badge>
    </CardAction>
  </CardHeader>
  <CardContent>
    <Text>5 seats, unlimited projects, email support.</Text>
  </CardContent>
  <CardFooter>
    <Button size="sm">Manage plan</Button>
  </CardFooter>
</Card>`,
    preview: `<div class="pv-card" style="max-width:300px">
  <div class="pv-card-row">
    <div>
      <div class="pv-card-title">Team plan</div>
      <div class="pv-card-desc">Everything you need to ship desktop apps.</div>
    </div>
    <span class="pv-badge secondary">Active</span>
  </div>
  <div class="pv-card-desc" style="color:#0a0a0a">5 seats, unlimited projects, email support.</div>
  <div><span class="pv-btn default sm">Manage plan</span></div>
</div>`,
    notes: [
      "Put the title/description before <code>CardContent</code>; <code>CardAction</code> sits at the top-right of the header.",
    ],
  },
  {
    id: "alert",
    name: "Alert",
    kind: "component",
    category: "primitives",
    summary: "An inline callout with a leading icon badge, title, description and optional action.",
    imports: ["Alert", "AlertTitle", "AlertDescription"],
    props: [
      { name: "variant", type: "\"default\" | \"destructive\"", default: "\"default\"", description: "Colour treatment." },
      { name: "title", type: "HollowChild", default: "-", description: "Bold heading line." },
      { name: "description", type: "HollowChild", default: "-", description: "Supporting text." },
      { name: "icon", type: "HollowChild", default: "i / ! badge", description: "Leading icon content." },
      { name: "action", type: "HollowChild", default: "-", description: "Trailing action (for example a small Button)." },
      { name: "children", type: "HollowChild", default: "-", description: "Extra body content below the description." },
      { name: "id", type: "string", default: "generated", description: "Element id." },
      { name: "style", type: "Record<string, unknown>", default: "-", description: "Inline style overrides." },
    ],
    example: `<Column gap={10} style={{ width: 380 }}>
  <Alert title="Heads up" description="Your settings are saved automatically." />
  <Alert
    variant="destructive"
    title="Delete project?"
    description="This action cannot be undone."
    action={<Button variant="destructive" size="sm">Delete</Button>}
  />
</Column>`,
    preview: `<div class="pv-col">
  <div class="pv-alert"><span style="width:18px;height:18px;border-radius:99px;background:#f5f5f5;display:grid;place-items:center;font-size:.66rem;font-weight:700;flex:none">i</span><div><b>Heads up</b>Your settings are saved automatically.</div></div>
  <div class="pv-alert destructive"><span style="width:18px;height:18px;border-radius:99px;background:#fee2e2;display:grid;place-items:center;font-size:.66rem;font-weight:700;flex:none">!</span><div><b>Delete project?</b>This action cannot be undone.</div></div>
</div>`,
    notes: [
      "<code>AlertTitle</code> and <code>AlertDescription</code> are available for custom layouts inside an Alert.",
    ],
  },
  {
    id: "avatar",
    name: "Avatar",
    kind: "component",
    category: "primitives",
    summary: "A circular image with an initials or icon fallback when no source is given.",
    imports: ["Avatar"],
    props: [
      { name: "src", type: "string", default: "-", description: "Image source (bundled asset, path, data or remote URL)." },
      { name: "alt", type: "string", default: "\"\"", description: "Alternative text." },
      { name: "fallback", type: "HollowChild", default: "-", description: "Content shown when src is missing or fails to load." },
      { name: "size", type: "number", default: "36", description: "Diameter in pixels." },
      { name: "id", type: "string", default: "generated", description: "Element id." },
      { name: "style", type: "Record<string, unknown>", default: "-", description: "Inline style overrides." },
    ],
    example: `<Row gap={8} style={{ alignItems: "center" }}>
  <Avatar size={40} fallback="AL" />
  <Avatar size={32} fallback="MK" />
  <Avatar size={28} src="/avatars/me.png" alt="Me" fallback="ME" />
</Row>`,
    preview: `<div class="pv-row">
  <span class="pv-avatar">AL</span>
  <span class="pv-avatar sm">MK</span>
  <span class="pv-avatar sm muted">ME</span>
</div>`,
    notes: [
      "Images are decoded natively on Windows and Linux; the Android backend has no image decoder yet, so the fallback is shown there.",
    ],
  },
  {
    id: "label",
    name: "Label",
    kind: "component",
    category: "primitives",
    summary: "Form label that focuses the control named by <code>htmlFor</code>, or the enclosing <code>FormField</code>'s control when clicked, with a required marker and invalid colouring.",
    imports: ["Label"],
    props: [
      { name: "children", type: "HollowChild", default: "-", description: "Label text." },
      { name: "htmlFor", type: "string", default: "enclosing FormField", description: "Id of the control to focus on click." },
      { name: "required", type: "boolean", default: "FormField required", description: "Shows a destructive * marker (aria-hidden)." },
      { name: "invalid", type: "boolean", default: "FormField invalid", description: "Paints the label with the destructive token." },
      { name: "disabled", type: "boolean", default: "false", description: "Dims the label." },
      { name: "id", type: "string", default: "generated", description: "Element id." },
      { name: "style", type: "Record<string, unknown>", default: "-", description: "Inline style overrides." },
    ],
    example: `<Column gap={6} style={{ width: 260 }}>
  <Label htmlFor="email" required>Email address</Label>
  <Input id="email" value={email} onChange={setEmail} placeholder="you@example.com" />
</Column>`,
    preview: `<div class="pv-field">
  <span class="pv-field-label">Email address <span style="color:#e7000b">*</span></span>
  <span class="pv-input">you@example.com</span>
</div>`,
    notes: [
      "The <code>Label</code> component is exported from <code>@vaderjs/hollow</code>; inside a <code>FormField</code> it inherits required, invalid and the control id automatically.",
    ],
  },
  {
    id: "input",
    name: "Input",
    kind: "component",
    category: "primitives",
    summary: "Single-line text field styled with the default theme. Wraps Hollow's native <code>TextInput</code> and wires itself into <code>FormField</code> when placed inside one.",
    imports: ["Input"],
    props: [
      { name: "value", type: "string", default: "-", description: "Current text." },
      { name: "onChange", type: "(value: string) => void", default: "-", description: "Called on every edit." },
      { name: "onSubmit", type: "() => void", default: "submit form in FormField", description: "Called when Enter is pressed." },
      { name: "placeholder", type: "string", default: "\"\"", description: "Hint text when empty." },
      { name: "disabled", type: "boolean", default: "false", description: "Disables editing." },
      { name: "width", type: "number", default: "220", description: "Field width in pixels." },
      { name: "ref", type: "Ref<TextInputHandle>", default: "-", description: "Handle with focus, blur, clear, selectAll, setSelection." },
      { name: "id", type: "string", default: "generated / FormField id", description: "Element id." },
      { name: "name / required / invalid / aria-*", type: "form semantic props", default: "-", description: "Forwarded to the focusable host for accessibility and validation." },
      { name: "style", type: "Record<string, unknown>", default: "-", description: "Inline style overrides." },
    ],
    example: `function EmailField() {
  const [email, setEmail] = useState("");
  return (
    <Column gap={6} style={{ width: 300 }}>
      <Label htmlFor="email">Email</Label>
      <Input id="email" value={email} onChange={setEmail} placeholder="you@example.com" />
    </Column>
  );
}`,
    preview: `<div class="pv-field">
  <span class="pv-field-label">Email</span>
  <span class="pv-input focus">you@example.com</span>
</div>`,
    notes: [
      "Inside a <code>FormField</code>, <code>Input</code> gets the field id/name, required and invalid state, aria wiring, blur validation and Enter-to-submit automatically.",
      "<code>TextInput</code> is the unstyled native-backed input if you want to build your own visuals.",
    ],
  },
  {
    id: "textarea",
    name: "Textarea",
    kind: "component",
    category: "primitives",
    summary: "Multi-line text field styled with the default theme. Enter inserts a newline rather than submitting.",
    imports: ["Textarea"],
    props: [
      { name: "value", type: "string", default: "-", description: "Current text." },
      { name: "onChange", type: "(value: string) => void", default: "-", description: "Called on every edit." },
      { name: "placeholder", type: "string", default: "\"\"", description: "Hint text when empty." },
      { name: "disabled", type: "boolean", default: "false", description: "Disables editing." },
      { name: "width", type: "number", default: "280", description: "Field width in pixels." },
      { name: "height", type: "number", default: "96", description: "Field height in pixels." },
      { name: "ref", type: "Ref<TextAreaHandle>", default: "-", description: "Handle with focus, blur, clear, selectAll, setSelection." },
      { name: "name / required / invalid / aria-*", type: "form semantic props", default: "-", description: "Forwarded to the host for accessibility and validation." },
      { name: "style", type: "Record<string, unknown>", default: "-", description: "Inline style overrides." },
    ],
    example: `function Notes() {
  const [notes, setNotes] = useState("");
  return (
    <Column gap={6} style={{ width: 320 }}>
      <Label htmlFor="notes">Notes</Label>
      <Textarea id="notes" value={notes} onChange={setNotes} placeholder="Add context for your team..." height={100} />
    </Column>
  );
}`,
    preview: `<div class="pv-field">
  <span class="pv-field-label">Notes</span>
  <div style="width:250px;height:70px;border:1px solid #e5e5e5;border-radius:8px;background:#fff;padding:9px 11px;font-family:var(--font-sans);font-size:.82rem;color:#737373">Add context for your team...</div>
</div>`,
    notes: [
      "Like <code>Input</code>, <code>Textarea</code> picks up <code>FormField</code> semantics when nested in one.",
      "<code>TextArea</code> (different casing) is the unstyled native-backed version.",
    ],
  },
  {
    id: "feedback",
    name: "Skeleton, Separator, Kbd, Spinner",
    kind: "component",
    category: "primitives",
    summary: "Small presentational helpers for loading and placeholder states.",
    imports: ["Skeleton", "Separator", "Kbd", "Spinner"],
    props: [
      { name: "Skeleton: width / height / radius", type: "number", default: "fill / 14 / theme md", description: "Placeholder block painted with the muted token." },
      { name: "Separator: orientation", type: "\"horizontal\" | \"vertical\"", default: "\"horizontal\"", description: "A 1px rule using the border token; vertical stretches 20px." },
      { name: "Kbd: children", type: "HollowChild", default: "-", description: "Keyboard key cap, e.g. Ctrl + K." },
      { name: "Spinner: size", type: "number", default: "16", description: "Loading indicator (role status, aria-label Loading)." },
    ],
    example: `<Column gap={10} style={{ width: 260 }}>
  <Row gap={8} style={{ alignItems: "center" }}>
    <Spinner />
    <Text style={{ color: "#737373" }}>Loading tasks...</Text>
  </Row>
  <Skeleton width={200} height={12} />
  <Skeleton width={140} height={12} />
  <Separator />
  <Row gap={6} style={{ alignItems: "center" }}>
    <Text>Quick search</Text>
    <Kbd>Ctrl</Kbd>
    <Kbd>K</Kbd>
  </Row>
</Column>`,
    preview: `<div class="pv-col" style="max-width:280px">
  <div class="pv-row"><span class="pv-spinner"></span><span style="font-family:var(--font-sans);font-size:.82rem;color:#737373">Loading tasks...</span></div>
  <div class="pv-skel" style="width:200px"></div>
  <div class="pv-skel" style="width:140px"></div>
  <div class="pv-sep"></div>
  <div class="pv-row"><span style="font-family:var(--font-sans);font-size:.82rem;color:#0a0a0a">Quick search</span><span class="pv-kbd">Ctrl</span><span class="pv-kbd">K</span></div>
</div>`,
    notes: [
      "Skeleton has no shimmer by default; add a CSS class with <code>@keyframes</code> if you want one.",
    ],
  },

  /* ------------------------------------------------------------------ */
  /* Forms & inputs                                                      */
  /* ------------------------------------------------------------------ */
  {
    id: "checkbox",
    name: "Checkbox",
    kind: "component",
    category: "forms",
    summary: "A controlled checkbox with Space/Enter toggling, a label child and an <code>indeterminate</code> mixed state.",
    imports: ["Checkbox"],
    props: [
      { name: "checked", type: "boolean", default: "-", description: "Current checked state (required)." },
      { name: "onChange", type: "(checked: boolean) => void", default: "-", description: "Called with the next state (required)." },
      { name: "indeterminate", type: "boolean", default: "false", description: "Shows the mixed mark and reports aria-checked=\"mixed\"; toggling reports true." },
      { name: "children", type: "HollowChild", default: "-", description: "Label shown beside the box." },
      { name: "disabled", type: "boolean", default: "false", description: "Disables toggling." },
      { name: "name / required / invalid / aria-*", type: "form semantic props", default: "-", description: "Inherited from a surrounding FormField, or passed explicitly." },
      { name: "ref", type: "Ref<HollowNodeHandle>", default: "-", description: "Host node handle." },
      { name: "id", type: "string", default: "generated", description: "Element id." },
      { name: "style", type: "Record<string, unknown>", default: "-", description: "Inline style overrides." },
    ],
    example: `const [checked, setChecked] = useState(false);

<Column gap={8}>
  <Checkbox checked={checked} onChange={setChecked}>
    Email me product updates
  </Checkbox>
  <Checkbox checked={false} indeterminate onChange={() => {}}>
    Select all (partial)
  </Checkbox>
</Column>`,
    preview: `<div class="pv-col">
  <span class="pv-choice"><span class="pv-check on"></span>Email me product updates</span>
  <span class="pv-choice"><span class="pv-check"></span>Weekly digest</span>
  <span class="pv-choice"><span class="pv-check indet"></span>Select all (partial)</span>
</div>`,
    notes: [
      "The whole row is focusable and clickable, so the label text toggles the box too.",
    ],
  },
  {
    id: "switch",
    name: "Switch",
    kind: "component",
    category: "forms",
    summary: "A controlled on/off toggle for settings that apply immediately.",
    imports: ["Switch"],
    props: [
      { name: "checked", type: "boolean", default: "-", description: "Current state (required)." },
      { name: "onChange", type: "(checked: boolean) => void", default: "-", description: "Called with the next state (required)." },
      { name: "children", type: "HollowChild", default: "-", description: "Label shown beside the switch." },
      { name: "disabled", type: "boolean", default: "false", description: "Disables toggling." },
      { name: "name / required / invalid / aria-*", type: "form semantic props", default: "-", description: "Inherited from a surrounding FormField, or passed explicitly." },
      { name: "ref", type: "Ref<HollowNodeHandle>", default: "-", description: "Host node handle." },
      { name: "id", type: "string", default: "generated", description: "Element id." },
      { name: "style", type: "Record<string, unknown>", default: "-", description: "Inline style overrides." },
    ],
    example: `const [compact, setCompact] = useState(true);

<Switch checked={compact} onChange={setCompact}>
  Compact layout
</Switch>`,
    preview: `<div class="pv-col">
  <span class="pv-choice"><span class="pv-switch on"></span>Compact layout</span>
  <span class="pv-choice"><span class="pv-switch"></span>Launch at login</span>
</div>`,
    notes: [
      "Use <code>Switch</code> for immediate settings and <code>Checkbox</code> inside forms that are submitted later.",
    ],
  },
  {
    id: "radio-group",
    name: "RadioGroup",
    kind: "component",
    category: "forms",
    summary: "A controlled single-choice group rendered from an <code>options</code> array, with arrow-key navigation.",
    imports: ["RadioGroup"],
    props: [
      { name: "value", type: "string", default: "-", description: "Selected option value (required)." },
      { name: "options", type: "RadioOption[]", default: "-", description: "Array of { value, label } (required)." },
      { name: "onChange", type: "(value: string) => void", default: "-", description: "Called with the newly selected value (required)." },
      { name: "direction", type: "\"row\" | \"column\"", default: "\"column\"", description: "Layout direction of the options." },
      { name: "disabled", type: "boolean", default: "false", description: "Disables every option." },
      { name: "name / required / invalid / aria-*", type: "form semantic props", default: "-", description: "Inherited from a surrounding FormField, or passed explicitly." },
      { name: "id", type: "string", default: "generated", description: "Element id." },
      { name: "style", type: "Record<string, unknown>", default: "-", description: "Inline style overrides." },
    ],
    example: `const [plan, setPlan] = useState("team");

<RadioGroup
  value={plan}
  onChange={setPlan}
  direction="row"
  options={[
    { value: "personal", label: "Personal" },
    { value: "team", label: "Team" },
    { value: "enterprise", label: "Enterprise" },
  ]}
/>`,
    preview: `<div class="pv-col">
  <span class="pv-choice"><span style="width:16px;height:16px;border-radius:99px;border:1.5px solid #d4d4d4;display:inline-grid;place-items:center;flex:none"></span>Personal</span>
  <span class="pv-choice"><span style="width:16px;height:16px;border-radius:99px;border:1.5px solid #171717;display:inline-grid;place-items:center;flex:none"><i style="width:8px;height:8px;border-radius:99px;background:#171717;display:block"></i></span>Team</span>
  <span class="pv-choice"><span style="width:16px;height:16px;border-radius:99px;border:1.5px solid #d4d4d4;display:inline-grid;place-items:center;flex:none"></span>Enterprise</span>
</div>`,
    notes: [
      "Options are wrapped in an element with <code>role=\"radiogroup\"</code>; each option reports its checked state to assistive tech.",
    ],
  },
  {
    id: "select",
    name: "Select",
    kind: "component",
    category: "forms",
    summary: "A controlled dropdown that opens an option list below the trigger, with keyboard support and a placeholder.",
    imports: ["Select"],
    props: [
      { name: "value", type: "string", default: "-", description: "Selected option value (required)." },
      { name: "options", type: "SelectOption[]", default: "-", description: "Array of { value, label, disabled? } (required)." },
      { name: "onChange", type: "(value: string) => void", default: "-", description: "Called with the chosen value (required)." },
      { name: "placeholder", type: "string", default: "\"Select an option\"", description: "Shown when value matches no option." },
      { name: "disabled", type: "boolean", default: "false", description: "Disables opening the list." },
      { name: "width", type: "number", default: "220", description: "Trigger width in pixels." },
      { name: "ref", type: "Ref<HollowNodeHandle>", default: "-", description: "Host node handle." },
      { name: "name / required / invalid / aria-*", type: "form semantic props", default: "-", description: "Inherited from a surrounding FormField, or passed explicitly." },
      { name: "id", type: "string", default: "generated", description: "Element id." },
      { name: "style", type: "Record<string, unknown>", default: "-", description: "Inline style overrides." },
    ],
    example: `const [priority, setPriority] = useState("normal");

<Select
  value={priority}
  onChange={setPriority}
  width={200}
  options={[
    { value: "low", label: "Low" },
    { value: "normal", label: "Normal" },
    { value: "high", label: "High" },
    { value: "urgent", label: "Urgent", disabled: true },
  ]}
/>`,
    preview: `<div style="display:flex;flex-direction:column;gap:6px;width:220px;font-family:var(--font-sans);font-size:.82rem">
  <div style="display:flex;align-items:center;justify-content:space-between;height:36px;padding:0 11px;border:1px solid #0a0a0a;border-radius:8px;background:#fff;color:#0a0a0a;box-shadow:0 0 0 3px rgba(10,10,10,.08)"><span>Normal</span><span style="color:#737373;font-size:.7rem">v</span></div>
  <div style="border:1px solid #e5e5e5;border-radius:8px;background:#fff;padding:4px;box-shadow:0 10px 24px -14px rgba(0,0,0,.3);display:flex;flex-direction:column;gap:1px">
    <span style="padding:6px 9px;border-radius:6px;color:#0a0a0a">Low</span>
    <span style="padding:6px 9px;border-radius:6px;background:#f5f5f5;color:#0a0a0a;font-weight:600">Normal</span>
    <span style="padding:6px 9px;border-radius:6px;color:#0a0a0a">High</span>
    <span style="padding:6px 9px;border-radius:6px;color:#b4b4b4">Urgent</span>
  </div>
</div>`,
    notes: [
      "Escape closes the list; Enter/Space and the arrow keys move through options. The open list is positioned above other content.",
    ],
  },
  {
    id: "slider",
    name: "Slider",
    kind: "component",
    category: "forms",
    summary: "A controlled horizontal slider. Press the track or knob and drag to change the value, or focus it and use the arrow keys.",
    imports: ["Slider"],
    props: [
      { name: "value", type: "number", default: "-", description: "Current value (required)." },
      { name: "onChange", type: "(value: number) => void", default: "-", description: "Called with the clamped, stepped value (required)." },
      { name: "min", type: "number", default: "0", description: "Minimum value." },
      { name: "max", type: "number", default: "100", description: "Maximum value." },
      { name: "step", type: "number", default: "1", description: "Increment for dragging and arrow keys." },
      { name: "width", type: "number", default: "220", description: "Track width in pixels." },
      { name: "disabled", type: "boolean", default: "false", description: "Disables interaction." },
      { name: "ref", type: "Ref<HollowNodeHandle>", default: "-", description: "Host node handle." },
      { name: "name / required / invalid / aria-*", type: "form semantic props", default: "-", description: "Inherited from a surrounding FormField, or passed explicitly." },
      { name: "id", type: "string", default: "generated", description: "Element id." },
      { name: "style", type: "Record<string, unknown>", default: "-", description: "Inline style overrides." },
    ],
    example: `const [volume, setVolume] = useState(60);

<Column gap={6} style={{ width: 260 }}>
  <Text>Output volume: {volume}%</Text>
  <Slider value={volume} onChange={setVolume} min={0} max={100} step={5} />
</Column>`,
    preview: `<div class="pv-row" style="width:100%;max-width:300px">
  <div class="pv-slider" style="flex:1">
    <div class="pv-track"><i></i><b></b></div>
  </div>
  <span style="font-family:var(--font-mono);font-size:.74rem;color:#737373">62</span>
</div>`,
    notes: [
      "Dragging is supported: press the track or knob, move the pointer, then release. Arrow keys nudge by <code>step</code>; Home/End jump to the ends.",
      "The value is always clamped to <code>[min, max]</code> and snapped to <code>step</code>.",
    ],
  },
  {
    id: "progress",
    name: "Progress",
    kind: "component",
    category: "forms",
    summary: "A determinate progress bar with an optional label above it.",
    imports: ["Progress"],
    props: [
      { name: "value", type: "number", default: "-", description: "Current progress (required)." },
      { name: "max", type: "number", default: "100", description: "Value that represents full progress." },
      { name: "label", type: "HollowChild", default: "-", description: "Caption shown above the track." },
      { name: "width", type: "number", default: "220", description: "Bar width in pixels." },
      { name: "id", type: "string", default: "generated", description: "Element id." },
      { name: "style", type: "Record<string, unknown>", default: "-", description: "Inline style overrides." },
    ],
    example: `<Column gap={10} style={{ width: 280 }}>
  <Progress value={68} label="Uploading files..." />
  <Progress value={2} max={4} label="Step 2 of 4" />
</Column>`,
    preview: `<div class="pv-col" style="max-width:280px">
  <span style="font-family:var(--font-sans);font-size:.8rem;font-weight:600;color:#0a0a0a">Uploading files...</span>
  <div class="pv-progress"><i></i></div>
</div>`,
    notes: [
      "Values outside <code>[0, max]</code> are clamped; the fill width is rounded to whole pixels.",
    ],
  },
  {
    id: "toggle",
    name: "Toggle",
    kind: "component",
    category: "forms",
    summary: "A two-state button for formatting or filter toggles, controllable or uncontrolled.",
    imports: ["Toggle"],
    props: [
      { name: "children", type: "HollowChild", default: "-", description: "Toggle label or icon." },
      { name: "pressed", type: "boolean", default: "-", description: "Controlled pressed state." },
      { name: "defaultPressed", type: "boolean", default: "false", description: "Initial state when uncontrolled." },
      { name: "onPressedChange", type: "(pressed: boolean) => void", default: "-", description: "Called when the state changes." },
      { name: "variant", type: "\"default\" | \"outline\"", default: "\"default\"", description: "Visual style." },
      { name: "size", type: "\"sm\" | \"default\" | \"lg\"", default: "\"default\"", description: "Button size." },
      { name: "disabled", type: "boolean", default: "false", description: "Disables toggling." },
      { name: "id", type: "string", default: "generated", description: "Element id." },
      { name: "style", type: "Record<string, unknown>", default: "-", description: "Inline style overrides." },
    ],
    example: `const [bold, setBold] = useState(true);
const [italic, setItalic] = useState(false);

<Row gap={6}>
  <Toggle variant="outline" size="sm" pressed={bold} onPressedChange={setBold}>Bold</Toggle>
  <Toggle variant="outline" size="sm" pressed={italic} onPressedChange={setItalic}>Italic</Toggle>
</Row>`,
    preview: `<div class="pv-tabs">
  <span class="pv-tab active">Bold</span>
  <span class="pv-tab">Italic</span>
  <span class="pv-tab">Underline</span>
</div>`,
    notes: [
      "Toggle is exported from the forms set and reports <code>aria-pressed</code> for assistive technology.",
    ],
  },
  {
    id: "text-input",
    name: "TextInput, TextArea",
    kind: "component",
    category: "forms",
    summary: "Unstyled, native-backed single-line and multi-line text editors that you can style yourself. <code>Input</code> and <code>Textarea</code> are the themed wrappers.",
    imports: ["TextInput", "TextArea"],
    props: [
      { name: "value / onChange", type: "string, (value: string) => void", default: "-", description: "Controlled text value." },
      { name: "onSubmit", type: "() => void", default: "-", description: "TextInput only: called on Enter." },
      { name: "onBlur", type: "() => void", default: "-", description: "Called when focus leaves the field." },
      { name: "placeholder", type: "string", default: "\"\"", description: "Hint text." },
      { name: "disabled / invalid / required / name", type: "field state", default: "false / false / false / -", description: "Semantic attributes forwarded to the focusable host." },
      { name: "width / height", type: "number", default: "theme default", description: "Box size in pixels (TextArea height defaults to 84)." },
      { name: "ref", type: "Ref<TextInputHandle | TextAreaHandle>", default: "-", description: "Handle: focus(), blur(), clear(), selectAll(), setSelection(start, end?)." },
      { name: "focusStyle", type: "Record<string, unknown>", default: "-", description: "Style overrides applied while focused." },
      { name: "style", type: "Record<string, unknown>", default: "-", description: "Inline style overrides." },
    ],
    example: `const inputRef = useRef<TextInputHandle>(null);
const [query, setQuery] = useState("");

<Column gap={8}>
  <TextInput
    ref={inputRef}
    value={query}
    onChange={setQuery}
    placeholder="Search..."
    width={280}
    focusStyle={{ borderColor: "#4f46e5" }}
  />
  <Button size="sm" variant="outline" onClick={() => inputRef.current?.clear()}>
    Clear
  </Button>
  <TextArea value={query} onChange={setQuery} width={280} height={90} placeholder="Details..." />
</Column>`,
    preview: `<div class="pv-col" style="max-width:300px">
  <div class="pv-field">
    <span class="pv-field-label">Focused TextInput</span>
    <span class="pv-input focus">Search...<span style="display:inline-block;width:1.5px;height:1.05em;margin-left:2px;background:#0a0a0a;vertical-align:middle"></span></span>
  </div>
  <div class="pv-field">
    <span class="pv-field-label">TextArea</span>
    <div style="width:250px;height:64px;border:1px solid #e5e5e5;border-radius:8px;background:#fff;padding:9px 11px;font-family:var(--font-sans);font-size:.82rem;color:#737373">Details...</div>
  </div>
</div>`,
    notes: [
      "These are the native text editors (IME, selection and clipboard behave like the platform's own controls). Use <code>Input</code>/<code>Textarea</code> for the default look, or these when you want full control.",
    ],
  },
  {
    id: "form",
    name: "Form, FormField, useForm",
    kind: "component",
    category: "forms",
    summary: "Headless form state and validation with semantic field components. <code>useForm</code> manages values, errors, touched, submission and focus; <code>Form</code>/<code>FormField</code> wire ids, labels, descriptions and error messages to the controls inside.",
    imports: ["Form", "FormField", "FormLabel", "FormDescription", "FormMessage", "useForm", "isEmptyFieldValue", "validateFieldValue", "validateFormValues"],
    props: [
      { name: "initialValues", type: "FormValues", default: "-", description: "useForm config: starting values (copied)." },
      { name: "rules", type: "Partial<Record<FieldName, FieldRules>>", default: "-", description: "Per-field rules: required, minLength, maxLength, min, max, pattern, validate." },
      { name: "validate", type: "FormValidator", default: "-", description: "Whole-form check (for example cross-field); fills fields without a field-rule error." },
      { name: "validateOn", type: "\"blur\" | \"change\" | \"submit\"", default: "\"blur\"", description: "When fields revalidate." },
      { name: "onSubmit", type: "(values, helpers) => void | Promise<void>", default: "-", description: "Called when valid. Helpers expose form, reset, setValue, setError, setSubmitError. A thrown error becomes submitError." },
      { name: "form", type: "FormApi", default: "-", description: "Form prop: the object returned by useForm()." },
      { name: "label", type: "string", default: "-", description: "Form prop: accessible name (aria-label) for role=form." },
      { name: "name", type: "string", default: "-", description: "FormField prop: key in the form values and rules." },
      { name: "label / description", type: "HollowChild", default: "-", description: "FormField prop: rendered above/below the control and linked via aria-labelledby/describedby." },
      { name: "showMessage", type: "boolean", default: "true", description: "FormField prop: render the error message automatically below the control." },
      { name: "required / invalid", type: "boolean", default: "from rules / error", description: "FormField prop: override the derived flags." },
    ],
    example: `import { Button, Column, Form, FormField, Input, useForm } from "@vaderjs/hollow";

export function SignupForm() {
  const form = useForm({
    initialValues: { name: "", email: "" },
    rules: {
      name: { required: "Tell us your name", minLength: { value: 2, message: "At least 2 characters" } },
      email: { required: true, pattern: { value: /^\\S+@\\S+\\.\\S+$/, message: "Enter a valid email" } },
    },
    validateOn: "blur",
    onSubmit: async (values) => {
      await api.createAccount(values);
    },
  });

  return (
    <Form form={form} label="Create account" style={{ width: 340, gap: 14 }}>
      <FormField name="name" label="Name" description="Shown on your profile">
        <Input />
      </FormField>
      <FormField name="email" label="Email">
        <Input placeholder="you@example.com" />
      </FormField>
      <Button onClick={() => form.handleSubmit()} disabled={form.isSubmitting}>
        {form.isSubmitting ? "Creating..." : "Create account"}
      </Button>
    </Form>
  );
}`,
    preview: `<div class="pv-col" style="max-width:300px">
  <div class="pv-field">
    <span class="pv-field-label">Name</span>
    <span class="pv-input" style="width:100%">Ada Lovelace</span>
    <span style="font-family:var(--font-sans);font-size:.72rem;color:#737373">Shown on your profile</span>
  </div>
  <div class="pv-field">
    <span class="pv-field-label">Email <span style="color:#e7000b">*</span></span>
    <span class="pv-input" style="width:100%;border-color:#e7000b;color:#0a0a0a">ada@</span>
    <span style="font-family:var(--font-sans);font-size:.72rem;color:#b91c1c">Enter a valid email</span>
  </div>
  <div><span class="pv-btn default">Create account</span></div>
</div>`,
    notes: [
      "A <code>FormApi</code> exposes <code>values</code>, <code>errors</code>, <code>touched</code>, <code>dirty</code>, <code>isValid</code>, <code>isSubmitting</code>, <code>submitCount</code>, <code>submitError</code>, <code>setValue(name, value, { validate? })</code>, <code>setTouched</code>, <code>blur</code>, <code>validateField</code>, <code>validate</code>, <code>clearErrors</code>, <code>setError</code>, <code>setSubmitError</code>, <code>handleSubmit(onValid?)</code>, <code>reset(next?)</code>, <code>focus</code>, <code>controlId</code>, <code>isRequired</code> and <code>field(name)</code>.",
      "Controls (<code>Input</code>, <code>Textarea</code>, <code>Checkbox</code>, <code>Switch</code>, <code>RadioGroup</code>, <code>Select</code>, <code>Slider</code>) detect the surrounding <code>FormField</code> and take its id, name, required/invalid state, aria wiring and blur validation automatically. Put <code>FormLabel</code>/<code>FormDescription</code> before the control.",
      "Prefer <code>form.field(\"email\")</code> and spread it onto an <code>Input</code> when you are not using <code>FormField</code>.",
      "<code>handleSubmit</code> validates every field, marks them touched and focuses the first invalid control. Double submits return <code>false</code> while a handler is pending. A thrown error becomes <code>submitError</code> until the next edit or submit.",
      "Rules run in order: required, minLength/maxLength, min/max, pattern, then custom <code>validate</code>. Empty optional values skip the format rules; <code>0</code>, <code>true</code> and <code>false</code> count as filled.",
    ],
  },

  /* ------------------------------------------------------------------ */
  /* Overlays                                                            */
  /* ------------------------------------------------------------------ */
  {
    id: "dialog",
    name: "Dialog",
    kind: "component",
    category: "overlays",
    summary: "A modal panel with a translucent theme scrim, title, description, close button and footer actions. Mount it as a root sibling next to your main content.",
    imports: ["Dialog"],
    props: [
      { name: "open", type: "boolean", default: "-", description: "Controlled visibility." },
      { name: "onOpenChange", type: "(open: boolean) => void", default: "-", description: "Called when the dialog asks to open or close (backdrop, Escape, close button)." },
      { name: "onClose", type: "() => void", default: "-", description: "Legacy close callback." },
      { name: "title / description", type: "HollowChild", default: "-", description: "Header text." },
      { name: "children", type: "HollowChild", default: "-", description: "Body content." },
      { name: "footer / actions", type: "HollowChild", default: "-", description: "Action row at the bottom (actions is an alias)." },
      { name: "showCloseButton", type: "boolean", default: "true", description: "Shows the X button." },
      { name: "closeOnBackdrop", type: "boolean", default: "true", description: "Close when the backdrop is clicked." },
      { name: "closeOnEscape", type: "boolean", default: "true", description: "Close on Escape while focus is inside the dialog." },
      { name: "closeLabel", type: "string", default: "\"Close\"", description: "Accessible label for the close button." },
      { name: "role", type: "\"dialog\" | \"alertdialog\"", default: "\"dialog\"", description: "ARIA role for the panel." },
      { name: "initialFocus", type: "string", default: "first focusable", description: "Id of the element to focus when the dialog opens." },
      { name: "placement", type: "\"center\" | \"top\" | \"bottom\"", default: "\"center\"", description: "Vertical placement of the panel." },
      { name: "width", type: "number", default: "340", description: "Panel width in pixels." },
      { name: "id / style / panelStyle / backdropStyle", type: "string / style", default: "generated", description: "Id and style overrides." },
    ],
    example: `const [open, setOpen] = useState(false);

// Render Dialog as a sibling of your page root so its overlay covers everything.
<Dialog
  open={open}
  onOpenChange={setOpen}
  title="Delete workspace?"
  description="All projects and files in this workspace will be removed."
  footer={
    <Row gap={8} style={{ justifyContent: "flex-end" }}>
      <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
      <Button variant="destructive" onClick={() => deleteWorkspace()}>Delete</Button>
    </Row>
  }
/>`,
    preview: `<div class="pv-dialog">
  <div class="pv-dialog-title">Delete workspace?</div>
  <div class="pv-dialog-desc">All projects and files in this workspace will be removed.</div>
  <div class="pv-dialog-actions">
    <span class="pv-btn outline sm">Cancel</span>
    <span class="pv-btn destructive sm">Delete</span>
  </div>
</div>`,
    notes: [
      "The backdrop uses the theme's translucent <code>overlay</code> token (<code>rgba(0, 0, 0, 0.5)</code> in light and dark), painted through native ARGB so the page shows through dimmed. Override <code>overlay</code> or pass <code>backdropStyle</code> for a custom scrim.",
      "Mount the Dialog as a root sibling of your main column: <code>demo/app.tsx</code> renders it next to the scrolling content column.",
      "While open, focus stays in the dialog; Escape and a backdrop click close it unless disabled. <code>closeOnEscape={false}</code> ignores Escape and <code>initialFocus</code> picks an explicit first target id.",
    ],
  },
  {
    id: "dropdown-menu",
    name: "DropdownMenu",
    kind: "component",
    category: "overlays",
    summary: "A trigger button that opens a floating menu of items with optional shortcuts and destructive styling.",
    imports: ["DropdownMenu"],
    props: [
      { name: "items", type: "MenuItem[]", default: "-", description: "{ label?, kind? (\"item\" | \"separator\" | \"label\" | \"checkbox\" | \"radio\"), onSelect?, disabled?, shortcut?, destructive?, icon?, checked?, onCheckedChange? } (required)." },
      { name: "triggerLabel", type: "HollowChild", default: "\"Menu\"", description: "Trigger button content." },
      { name: "triggerVariant / triggerSize / triggerStyle", type: "Button style props", default: "\"outline\" / \"default\"", description: "How the trigger button is styled." },
      { name: "open / defaultOpen", type: "boolean", default: "- / false", description: "Controlled or initial open state." },
      { name: "onOpenChange", type: "(open: boolean) => void", default: "-", description: "Called when the menu opens or closes." },
      { name: "onSelect", type: "(item: DropdownMenuItem, index: number) => void", default: "-", description: "Called for any selected item (after its own onSelect)." },
      { name: "align", type: "\"start\" | \"end\"", default: "\"start\"", description: "Which edge of the trigger the menu aligns to." },
      { name: "width", type: "number", default: "196", description: "Menu width in pixels." },
      { name: "disabled", type: "boolean", default: "false", description: "Disables the trigger." },
      { name: "closeOnOutsideClick", type: "boolean", default: "true", description: "Dismiss when a click lands outside the menu (full-window backdrop)." },
      { name: "menuStyle / style / id", type: "-", default: "-", description: "Style overrides for the menu and wrapper." },
    ],
    example: `<DropdownMenu
  triggerLabel="Actions"
  align="end"
  items={[
    { label: "Open settings", shortcut: "Ctrl ,", onSelect: () => openSettings() },
    { label: "Duplicate", onSelect: () => duplicate() },
    { label: "Archive", disabled: true },
    { label: "Delete", destructive: true, onSelect: () => remove() },
  ]}
/>`,
    preview: `<div style="display:flex;flex-direction:column;gap:6px;width:210px;font-family:var(--font-sans);font-size:.82rem">
  <div style="align-self:flex-start;display:flex;align-items:center;gap:6px;height:32px;padding:0 12px;border:1px solid #d4d4d4;border-radius:8px;background:#fff;font-weight:600;color:#0a0a0a">Actions <span style="color:#737373;font-size:.66rem">v</span></div>
  <div style="border:1px solid #e5e5e5;border-radius:9px;background:#fff;padding:4px;box-shadow:0 10px 24px -14px rgba(0,0,0,.3);display:flex;flex-direction:column;gap:1px">
    <span style="display:flex;justify-content:space-between;padding:6px 9px;color:#0a0a0a">Open settings <span style="color:#737373;font-family:var(--font-mono);font-size:.68rem">Ctrl ,</span></span>
    <span style="padding:6px 9px;color:#0a0a0a">Duplicate</span>
    <span style="padding:6px 9px;color:#b4b4b4">Archive</span>
    <span style="padding:6px 9px;color:#e7000b">Delete</span>
  </div>
</div>`,
    notes: [
      "Items support <code>kind: \"separator\"</code>, <code>\"label\"</code>, <code>\"checkbox\"</code> and <code>\"radio\"</code> (with <code>checked</code> and <code>onCheckedChange</code>) in addition to normal items, plus an optional leading <code>icon</code>. Separators, labels and disabled items are skipped by keyboard navigation; selecting an item closes the menu first, then runs its handlers.",
      "Checkable items expose <code>menuitemcheckbox</code>/<code>menuitemradio</code> roles and <code>aria-checked</code>. Clicking outside dismisses through the shared backdrop unless <code>closeOnOutsideClick={false}</code>.",
    ],
  },
  {
    id: "alert-dialog",
    name: "AlertDialog",
    kind: "component",
    category: "overlays",
    summary: "A confirmation modal built on Dialog: role=\"alertdialog\", no close (X) button, Cancel/Confirm actions, initial focus on Cancel and focus restored afterwards.",
    imports: ["AlertDialog"],
    props: [
      { name: "open", type: "boolean", default: "-", description: "Controlled visibility." },
      { name: "onOpenChange", type: "(open: boolean) => void", default: "-", description: "Called with false when the dialog is dismissed or confirmed." },
      { name: "title / description / children", type: "HollowChild", default: "-", description: "Header and body content." },
      { name: "confirmLabel / cancelLabel", type: "HollowChild", default: "\"Continue\" / \"Cancel\"", description: "Button labels." },
      { name: "onConfirm / onCancel", type: "() => void", default: "-", description: "Runs after the dialog closes." },
      { name: "destructive", type: "boolean", default: "false", description: "Styles the confirm button as destructive." },
      { name: "showCancel", type: "boolean", default: "true", description: "Hide Cancel for a single-action acknowledgement." },
      { name: "confirmDisabled", type: "boolean", default: "false", description: "Disables the confirm button." },
      { name: "width / placement", type: "number / \"center\" | \"top\" | \"bottom\"", default: "360 / \"center\"", description: "Panel size and placement." },
      { name: "id / style / panelStyle / backdropStyle", type: "-", default: "generated", description: "Id and style overrides." },
    ],
    example: `<AlertDialog
  open={confirmOpen}
  onOpenChange={setConfirmOpen}
  title="Delete workspace?"
  description="All projects and files in this workspace will be removed."
  confirmLabel="Delete"
  destructive
  onConfirm={() => deleteWorkspace()}
  onCancel={() => trackDismiss()}
/>`,
    preview: `<div class="pv-dialog">
  <div class="pv-dialog-title">Delete workspace?</div>
  <div class="pv-dialog-desc">All projects and files in this workspace will be removed.</div>
  <div class="pv-dialog-actions">
    <span class="pv-btn outline sm">Cancel</span>
    <span class="pv-btn destructive sm">Delete</span>
  </div>
</div>`,
    notes: [
      "Built on <code>Dialog</code> with <code>role=\"alertdialog\"</code>, <code>showCloseButton={false}</code> and <code>closeOnBackdrop={false}</code>, so the backdrop and X button never dismiss it; Escape, Cancel and Confirm do.",
      "Initial focus lands on Cancel (or Confirm when <code>showCancel={false}</code>), and the previously focused element is restored once the dialog closes.",
    ],
  },
  {
    id: "popover",
    name: "Popover",
    kind: "component",
    category: "overlays",
    summary: "A non-modal floating panel anchored to a trigger. Clicking the trigger toggles it; outside clicks and Escape dismiss it.",
    imports: ["Popover"],
    props: [
      { name: "trigger", type: "HollowChild | (state: PopoverTriggerState) => HollowChild", default: "-", description: "Trigger element (cloned to add click/keyboard/aria wiring), render function receiving { open, toggle, close }, or plain content wrapped in a focusable button-like row (required)." },
      { name: "children", type: "HollowChild | (close: () => void) => HollowChild", default: "-", description: "Panel content, optionally a render function to close the panel." },
      { name: "open / defaultOpen", type: "boolean", default: "- / false", description: "Controlled or initial open state." },
      { name: "onOpenChange", type: "(open: boolean) => void", default: "-", description: "Called when the popover opens or closes." },
      { name: "side", type: "\"bottom\" | \"top\"", default: "\"bottom\"", description: "Which side of the trigger the panel opens on." },
      { name: "align", type: "\"start\" | \"end\"", default: "\"start\"", description: "Horizontal alignment against the trigger." },
      { name: "offset", type: "number", default: "8", description: "Gap in pixels between trigger and panel." },
      { name: "width", type: "number", default: "240", description: "Panel width in pixels." },
      { name: "disabled / closeOnOutsideClick / closeOnEscape", type: "boolean", default: "false / true / true", description: "Disable the trigger, outside-click dismissal or Escape." },
      { name: "role / label", type: "string", default: "\"dialog\" / -", description: "ARIA role and accessible name for the panel." },
      { name: "id / style / triggerStyle / contentStyle", type: "-", default: "generated", description: "Id and style overrides." },
    ],
    example: `<Popover
  trigger={<Button variant="outline">Filters</Button>}
  label="Filters"
  width={260}
>
  {(close) => (
    <Column gap={8}>
      <Switch checked={onlyMine} onChange={setOnlyMine} label="Only mine" />
      <Button size="sm" onClick={close}>Done</Button>
    </Column>
  )}
</Popover>`,
    preview: `<div style="display:flex;flex-direction:column;gap:8px;width:230px;font-family:var(--font-sans)">
  <span class="pv-btn outline sm" style="align-self:flex-start">Filters</span>
  <div style="border:1px solid #e5e5e5;border-radius:9px;background:#fff;padding:11px;box-shadow:0 10px 24px -14px rgba(0,0,0,.3);font-size:.78rem;color:#0a0a0a">Status: all &middot; <span style="color:#737373">Updated today</span></div>
</div>`,
    notes: [
      "The trigger clone keeps its own <code>onClick</code>/<code>onKeyDown</code> handlers and adds <code>aria-haspopup</code>, <code>aria-expanded</code> and <code>aria-controls</code>.",
      "The panel floats above a full-window backdrop, so clicking anywhere outside dismisses it. Escape closes it while the trigger or the panel has focus.",
    ],
  },
  {
    id: "context-menu",
    name: "ContextMenu",
    kind: "component",
    category: "overlays",
    summary: "A right-click menu: wrap any area, and right-clicking it opens a floating menu at the pointer with the shared MenuItem model.",
    imports: ["ContextMenu"],
    props: [
      { name: "items", type: "MenuItem[]", default: "-", description: "Menu entries: item, separator, label, checkbox or radio (required)." },
      { name: "children", type: "HollowChild", default: "-", description: "The right-click area content." },
      { name: "disabled", type: "boolean", default: "false", description: "Ignore right-clicks on the area." },
      { name: "open / onOpenChange", type: "boolean / (open: boolean) => void", default: "-", description: "Controlled open state." },
      { name: "onSelect", type: "(item: MenuItem, index: number) => void", default: "-", description: "Called for any chosen item (after its own onSelect)." },
      { name: "position", type: "{ x: number; y: number }", default: "pointer", description: "Controlled top-left position in wrapper-local coordinates." },
      { name: "width", type: "number", default: "196", description: "Menu width in pixels." },
      { name: "style / menuStyle / id", type: "-", default: "generated", description: "Wrapper/menu style overrides and id prefix." },
    ],
    example: `<ContextMenu
  items={[
    { label: "Rename", shortcut: "F2", onSelect: () => rename(file) },
    { kind: "separator" },
    { label: "Show hidden files", kind: "checkbox", checked: hidden, onCheckedChange: setHidden },
    { label: "Delete", destructive: true, onSelect: () => remove(file) },
  ]}
  style={{ flex: 1 }}
>
  <FileList files={files} />
</ContextMenu>`,
    preview: `<div style="display:flex;flex-direction:column;gap:6px;width:210px;font-family:var(--font-sans);font-size:.82rem">
  <div style="border:1px dashed #c4c4c4;border-radius:8px;padding:9px 11px;color:#525252;background:#fafafa">Right-click area</div>
  <div style="border:1px solid #e5e5e5;border-radius:9px;background:#fff;padding:4px;box-shadow:0 10px 24px -14px rgba(0,0,0,.3);display:flex;flex-direction:column;gap:1px;width:170px">
    <span style="display:flex;justify-content:space-between;padding:6px 9px;color:#0a0a0a">Rename <span style="color:#737373;font-family:var(--font-mono);font-size:.68rem">F2</span></span>
    <span style="height:1px;background:#e5e5e5;margin:3px 4px"></span>
    <span style="padding:6px 9px;color:#e7000b">Delete</span>
  </div>
</div>`,
    notes: [
      "Right-clicks travel through the native right-click queue (<code>hollow_has_right_click</code>, <code>hollow_get_right_click_x</code>, <code>hollow_get_right_click_y</code>, <code>hollow_clear_right_click</code>) into any node's <code>onContextMenu(localX, localY, absX, absY)</code> handler, so custom context areas work without this component too.",
      "The menu opens at the pointer, focuses its first actionable entry, and restores the previously focused control when an item is chosen, Escape is pressed or the backdrop is clicked.",
    ],
  },
  {
    id: "menubar",
    name: "Menubar",
    kind: "component",
    category: "overlays",
    summary: "A horizontal application menu bar (File / Edit / View ...) whose triggers open floating menus with full arrow-key navigation between menus.",
    imports: ["Menubar"],
    props: [
      { name: "menus", type: "MenubarMenu[]", default: "-", description: "{ label, items, disabled?, width? }[] where items use the MenuItem model (required)." },
      { name: "open / defaultOpen", type: "number | null", default: "- / null", description: "Controlled index of the open menu (null = all closed) or the initial one." },
      { name: "onOpenChange", type: "(index: number | null) => void", default: "-", description: "Called when a menu opens or closes." },
      { name: "onSelect", type: "(item: MenuItem, menuIndex: number, itemIndex: number) => void", default: "-", description: "Called for any chosen item." },
      { name: "width", type: "number", default: "196", description: "Default dropdown width (a menu's own width wins)." },
      { name: "closeOnOutsideClick", type: "boolean", default: "true", description: "Dismiss when a click lands outside the menubar." },
      { name: "style / menuStyle / id", type: "-", default: "generated", description: "Style overrides and id prefix." },
    ],
    example: `<Menubar
  menus={[
    { label: "File", items: [
      { label: "New", shortcut: "Ctrl+N", onSelect: () => newFile() },
      { label: "Open", shortcut: "Ctrl+O", onSelect: () => openFile() },
      { kind: "separator" },
      { label: "Quit", onSelect: () => quit() },
    ] },
    { label: "Edit", items: [
      { label: "Undo", shortcut: "Ctrl+Z", disabled: true },
      { label: "Redo", shortcut: "Ctrl+Y", disabled: true },
    ] },
  ]}
/>`,
    preview: `<div style="display:flex;flex-direction:column;gap:6px;font-family:var(--font-sans);font-size:.82rem;width:230px">
  <div style="display:flex;gap:2px;border-bottom:1px solid #e5e5e5;padding-bottom:4px">
    <span style="padding:4px 9px;border-radius:6px;background:#f5f5f5;color:#0a0a0a;font-weight:600">File</span>
    <span style="padding:4px 9px;border-radius:6px;color:#525252">Edit</span>
    <span style="padding:4px 9px;border-radius:6px;color:#525252">View</span>
  </div>
  <div style="border:1px solid #e5e5e5;border-radius:9px;background:#fff;padding:4px;box-shadow:0 10px 24px -14px rgba(0,0,0,.3);display:flex;flex-direction:column;gap:1px;width:170px">
    <span style="display:flex;justify-content:space-between;padding:6px 9px;color:#0a0a0a">New <span style="color:#737373;font-family:var(--font-mono);font-size:.68rem">Ctrl+N</span></span>
    <span style="display:flex;justify-content:space-between;padding:6px 9px;color:#0a0a0a">Open <span style="color:#737373;font-family:var(--font-mono);font-size:.68rem">Ctrl+O</span></span>
    <span style="height:1px;background:#e5e5e5;margin:3px 4px"></span>
    <span style="padding:6px 9px;color:#0a0a0a">Quit</span>
  </div>
</div>`,
    notes: [
      "Exposes <code>role=\"menubar\"</code> with <code>role=\"menuitem\"</code> triggers that carry <code>aria-haspopup=\"menu\"</code>, <code>aria-expanded</code> and <code>aria-controls</code>. <code>ArrowDown</code>/<code>ArrowUp</code> open and enter a menu (first/last actionable item), <code>ArrowLeft</code>/<code>ArrowRight</code> move between triggers or between open menus, and Escape closes with focus restored to the owning trigger.",
      "Keyboard navigation skips disabled triggers, disabled items, separators and labels. Checkbox and radio entries toggle through <code>onCheckedChange</code> and report <code>aria-checked</code>.",
    ],
  },  {
    id: "tooltip",
    name: "Tooltip",
    kind: "component",
    category: "overlays",
    summary: "A small floating label shown while the pointer hovers the trigger or the trigger has keyboard focus.",
    imports: ["Tooltip"],
    props: [
      { name: "content", type: "HollowChild", default: "-", description: "Tooltip text or content (required)." },
      { name: "children", type: "HollowChild", default: "-", description: "Trigger content. A single focusable child (for example Button) keeps its own focus handlers." },
      { name: "disabled", type: "boolean", default: "false", description: "Never show the tooltip." },
      { name: "width", type: "number", default: "auto", description: "Maximum bubble width in pixels." },
      { name: "contentStyle", type: "Record<string, unknown>", default: "-", description: "Style overrides for the bubble." },
      { name: "id / style", type: "string / style", default: "generated", description: "Id and wrapper style overrides." },
    ],
    example: `<Tooltip content="Copy link to clipboard">
  <Button variant="outline" size="sm" onClick={() => copyLink()}>Copy link</Button>
</Tooltip>`,
    preview: `<div style="display:flex;flex-direction:column;align-items:flex-start;gap:7px;font-family:var(--font-sans)">
  <span style="font-size:.7rem;font-weight:600;padding:5px 9px;border-radius:7px;background:#171717;color:#fafafa;box-shadow:0 8px 18px -10px rgba(0,0,0,.5)">Copy link to clipboard</span>
  <span class="pv-btn outline sm">Copy link</span>
</div>`,
    notes: [
      "Hover is tracked via mouse enter/leave; focus via focus/blur handlers that Tooltip wraps on a single element child. For non-focusable children the wrapper itself is focusable.",
    ],
  },

  /* ------------------------------------------------------------------ */
  /* Navigation                                                          */
  /* ------------------------------------------------------------------ */
  {
    id: "tabs",
    name: "Tabs",
    kind: "component",
    category: "navigation",
    summary: "Compound tabs: <code>Tabs</code> provides state, <code>TabsList</code> and <code>TabsTrigger</code> render the tab strip, and <code>TabsContent</code> shows the panel for the active value.",
    imports: ["Tabs", "TabsList", "TabsTrigger", "TabsContent"],
    props: [
      { name: "value", type: "string", default: "-", description: "Tabs: controlled active value." },
      { name: "defaultValue", type: "string", default: "\"\"", description: "Tabs: initial value when uncontrolled." },
      { name: "onValueChange", type: "(value: string) => void", default: "-", description: "Tabs: called when the active tab changes." },
      { name: "value (TabsTrigger / TabsContent)", type: "string", default: "-", description: "Identifies which tab a trigger activates and which panel a content block belongs to." },
      { name: "disabled", type: "boolean", default: "false", description: "TabsTrigger: disables that tab." },
      { name: "listStyle / style / id", type: "-", default: "-", description: "Style overrides for the tab strip, root and ids." },
    ],
    example: `const [tab, setTab] = useState("overview");

<Tabs value={tab} onValueChange={setTab} style={{ width: 380 }}>
  <TabsList>
    <TabsTrigger value="overview">Overview</TabsTrigger>
    <TabsTrigger value="activity">Activity</TabsTrigger>
    <TabsTrigger value="settings">Settings</TabsTrigger>
  </TabsList>
  <TabsContent value="overview">
    <Text>Project summary and recent files.</Text>
  </TabsContent>
  <TabsContent value="activity">
    <Text>Everything your team changed this week.</Text>
  </TabsContent>
  <TabsContent value="settings">
    <Text>Name, visibility and danger zone.</Text>
  </TabsContent>
</Tabs>`,
    preview: `<div style="display:flex;flex-direction:column;gap:10px;font-family:var(--font-sans)">
  <div class="pv-tabs">
    <span class="pv-tab active">Overview</span>
    <span class="pv-tab">Activity</span>
    <span class="pv-tab">Settings</span>
  </div>
  <div style="font-size:.82rem;color:#737373">Project summary and recent files.</div>
</div>`,
    notes: [
      "Triggers are focusable and activate on click, Enter, Space and the arrow keys.",
    ],
  },
  {
    id: "accordion",
    name: "Accordion",
    kind: "component",
    category: "navigation",
    summary: "Collapsible sections rendered from an <code>items</code> array, in single or multiple open mode.",
    imports: ["Accordion"],
    props: [
      { name: "items", type: "AccordionItem[]", default: "-", description: "{ value, title, content, disabled? } (required)." },
      { name: "type", type: "\"single\" | \"multiple\"", default: "\"single\"", description: "Whether one or many sections can be open." },
      { name: "value", type: "string | string[]", default: "-", description: "Controlled open item value(s)." },
      { name: "defaultValue", type: "string | string[]", default: "-", description: "Initially open item value(s)." },
      { name: "onValueChange", type: "(value: string | string[]) => void", default: "-", description: "Called when the open set changes." },
      { name: "collapsible", type: "boolean", default: "true", description: "In single mode, allows closing the open item by clicking it again." },
      { name: "id / style", type: "-", default: "-", description: "Id and style overrides." },
    ],
    example: `<Accordion
  type="single"
  defaultValue="shipping"
  items={[
    {
      value: "shipping",
      title: "How fast is shipping?",
      content: "Orders leave our warehouse within one business day.",
    },
    {
      value: "returns",
      title: "What is the return policy?",
      content: "Unopened items can be returned within 30 days.",
    },
    { value: "warranty", title: "Warranty", content: "Two years on all hardware.", disabled: true },
  ]}
/>`,
    preview: `<div style="width:100%;max-width:340px;border:1px solid #e5e5e5;border-radius:10px;background:#fff;font-family:var(--font-sans);font-size:.82rem;overflow:hidden">
  <div style="display:flex;justify-content:space-between;align-items:center;padding:10px 14px;font-weight:600;color:#0a0a0a">How fast is shipping? <span style="color:#737373;font-weight:400">^</span></div>
  <div style="padding:0 14px 11px;color:#737373">Orders leave our warehouse within one business day.</div>
  <div style="display:flex;justify-content:space-between;align-items:center;padding:10px 14px;border-top:1px solid #f0f0f0;font-weight:600;color:#0a0a0a">What is the return policy? <span style="color:#737373;font-weight:400">v</span></div>
</div>`,
    notes: [
      "Item ids are derived from the accordion id, and each header is a focusable button that toggles on click, Enter or Space.",
    ],
  },
  {
    id: "breadcrumb",
    name: "Breadcrumb",
    kind: "component",
    category: "navigation",
    summary: "A trail of clickable ancestor links ending in the current page.",
    imports: ["Breadcrumb"],
    props: [
      { name: "items", type: "BreadcrumbItem[]", default: "-", description: "{ label, onClick?, current? } (required)." },
      { name: "separator", type: "string", default: "\"/\"", description: "Text drawn between items." },
      { name: "id / style", type: "-", default: "-", description: "Id and style overrides." },
    ],
    example: `<Breadcrumb
  items={[
    { label: "Home", onClick: () => router.navigate("home") },
    { label: "Projects", onClick: () => router.navigate("projects") },
    { label: "Hollow", current: true },
  ]}
/>`,
    preview: `<div style="display:flex;gap:8px;align-items:center;font-family:var(--font-sans);font-size:.84rem">
  <span style="color:#4f46e5">Home</span><span style="color:#b4b4b4">/</span>
  <span style="color:#4f46e5">Projects</span><span style="color:#b4b4b4">/</span>
  <span style="color:#0a0a0a;font-weight:600">Hollow</span>
</div>`,
    notes: [
      "Items with <code>onClick</code> are rendered as focusable links; the <code>current</code> item is plain text with <code>aria-current=\"page\"</code>.",
    ],
  },
  {
    id: "router",
    name: "Router, RouterLink",
    kind: "component",
    category: "navigation",
    summary: "A lightweight in-app stack router. Screens are plain components registered by name; navigation state lives in the Router so <code>useRouter()</code>, <code>useRoute()</code> and <code>useParams()</code> work anywhere inside it.",
    imports: ["Router", "RouterLink", "useRouter", "useRoute", "useParams"],
    props: [
      { name: "routes", type: "Record<string, RouteComponent>", default: "-", description: "Route name to screen component. Define screens outside render so state survives." },
      { name: "initial / initialParams", type: "string / RouteParams", default: "first key / {}", description: "Entry opened on first render." },
      { name: "onChange", type: "(location, history) => void", default: "-", description: "Called after every effective stack change." },
      { name: "keepMounted", type: "boolean", default: "true", description: "Keep visited screens mounted (hidden) so their state survives back/forward." },
      { name: "fallback", type: "HollowChild", default: "-", description: "Shown when there are no routes or the active component is missing." },
      { name: "screenStyle / style / id", type: "-", default: "-", description: "Style for screen wrappers, root and id prefix." },
      { name: "RouterLink: to, params, replace, disabled, activeStyle", type: "-", default: "-", description: "Navigation link props. Sets aria-current=\"page\" when it targets the active route." },
      { name: "useRouter()", type: "RouterApi", default: "-", description: "location, name, params, history, canGoBack, canGoForward, hasRoute, navigate(name, params?, { replace? }), replace, back, forward, go(delta), reset." },
    ],
    example: `const routes = {
  home: HomeScreen,
  detail: DetailScreen, // receives { name, params }
};

function Nav() {
  const router = useRouter();
  return (
    <Row gap={8}>
      <RouterLink to="home">Home</RouterLink>
      <RouterLink to="detail" params={{ id: "42" }}>Open item 42</RouterLink>
      <Button size="sm" variant="ghost" disabled={!router.canGoBack} onClick={() => router.back()}>
        Back
      </Button>
    </Row>
  );
}

<Router initial="home" routes={routes} />`,
    preview: `<div style="display:flex;flex-direction:column;gap:9px;font-family:var(--font-sans)">
  <div class="pv-tabs">
    <span class="pv-tab active">Home</span>
    <span class="pv-tab">Item 42</span>
    <span class="pv-tab" style="color:#b4b4b4">Back</span>
  </div>
  <div style="font-size:.8rem;color:#737373">Active screen: <code>item 42</code> with params <code>{ id: "42" }</code></div>
</div>`,
    notes: [
      "The stack lives in a ref, so several <code>navigate</code>/<code>back</code>/<code>forward</code> calls in one tick see each other immediately.",
      "Unknown routes report a <code>router</code> diagnostic and never change history. Passing an inline arrow component as a route resets that screen's state on every render; use stable component references.",
      "<code>useRoute()</code> returns the active <code>{ name, params }</code> and <code>useParams()</code> returns just the params object; both throw outside a Router.",
    ],
  },

  /* ------------------------------------------------------------------ */
  /* Data display                                                        */
  /* ------------------------------------------------------------------ */
  {
    id: "table",
    name: "Table",
    kind: "component",
    category: "data",
    summary: "Composable table primitives with shared column sizing, optional row selection and keyboard-activatable rows.",
    imports: ["Table", "TableHeader", "TableBody", "TableFooter", "TableRow", "TableHead", "TableCell", "TableCaption"],
    props: [
      { name: "TableHead / TableCell: width", type: "number | \"auto\"", default: "flex", description: "Fixed pixel width, or \"auto\" to size to content. Omit to share remaining width with other flexible columns." },
      { name: "TableHead / TableCell: flex", type: "\"none\" | \"1\" | number", default: "1", description: "Flex weight for flexible columns; \"none\" sizes to content." },
      { name: "TableHead / TableCell: minWidth / maxWidth", type: "number", default: "-", description: "Bounds in pixels." },
      { name: "TableHead / TableCell: align", type: "\"left\" | \"center\" | \"right\"", default: "\"left\"", description: "Text alignment within the cell." },
      { name: "TableRow: selected", type: "boolean", default: "false", description: "Highlights the row with the muted token and marks aria-selected." },
      { name: "TableRow: disabled", type: "boolean", default: "false", description: "Row ignores input." },
      { name: "TableRow: onClick", type: "() => void", default: "-", description: "Makes the row focusable and activates on click, Enter or Space." },
      { name: "Table / TableRow / cell: id, style", type: "-", default: "-", description: "Ids and style overrides." },
    ],
    example: `<Table style={{ width: 460 }}>
  <TableCaption>Recent invoices</TableCaption>
  <TableHeader>
    <TableRow>
      <TableHead width={90}>Invoice</TableHead>
      <TableHead>Status</TableHead>
      <TableHead align="right" width={110}>Amount</TableHead>
    </TableRow>
  </TableHeader>
  <TableBody>
    <TableRow selected>
      <TableCell>INV-1042</TableCell>
      <TableCell>Paid</TableCell>
      <TableCell align="right">$250.00</TableCell>
    </TableRow>
    <TableRow onClick={() => open("INV-1041")}>
      <TableCell>INV-1041</TableCell>
      <TableCell>Pending</TableCell>
      <TableCell align="right">$150.00</TableCell>
    </TableRow>
  </TableBody>
</Table>`,
    preview: `<table class="pv-table" style="max-width:380px">
  <thead><tr><th>Invoice</th><th>Status</th><th style="text-align:right">Amount</th></tr></thead>
  <tbody>
    <tr class="sel"><td>INV-1042</td><td>Paid</td><td style="text-align:right">$250.00</td></tr>
    <tr><td>INV-1041</td><td>Pending</td><td style="text-align:right">$150.00</td></tr>
    <tr><td>INV-1040</td><td>Paid</td><td style="text-align:right">$150.00</td></tr>
  </tbody>
</table>`,
    notes: [
      "Header and body cells with the same sizing split the row identically regardless of text length, so columns line up without manual widths.",
      "Rows with <code>onClick</code> are focusable and can be activated from the keyboard.",
    ],
  },
  {
    id: "data-table",
    name: "DataTable",
    kind: "component",
    category: "data",
    summary: "A data-driven table built on the Table primitives: column definitions, aligned sizing, single or multiple row selection with a select-all checkbox, disabled rows, empty state and caption.",
    imports: ["DataTable"],
    props: [
      { name: "columns", type: "DataTableColumn<T>[]", default: "-", description: "{ key, header, cell?, width?, flex?, minWidth?, maxWidth?, align?, headerAlign?, headerStyle?, cellStyle? } (required)." },
      { name: "rows", type: "T[]", default: "-", description: "Row data (required)." },
      { name: "rowKey", type: "(row: T, rowIndex: number) => string | number", default: "-", description: "Stable key for each row (required)." },
      { name: "selectionMode", type: "\"none\" | \"single\" | \"multiple\"", default: "multiple if any selection prop is set, else none", description: "Row selection mode. Multiple adds per-row checkboxes and a select-all checkbox." },
      { name: "selectedKeys / defaultSelectedKeys", type: "readonly DataTableKey[]", default: "-", description: "Controlled or initial selected keys." },
      { name: "onSelectionChange", type: "(keys: DataTableKey[]) => void", default: "-", description: "Called with the next keys in row order, disabled rows excluded." },
      { name: "isRowDisabled", type: "(row: T, rowIndex: number) => boolean", default: "-", description: "Disabled rows cannot be selected or clicked and are skipped by select-all." },
      { name: "onRowClick", type: "(row: T, rowIndex: number) => void", default: "-", description: "Called after selection updates." },
      { name: "rowStyle", type: "(row, index, selected) => style", default: "-", description: "Extra per-row style." },
      { name: "selectAllLabel / selectRowLabel", type: "string / (row, index) => string", default: "built-in text", description: "Accessible labels for the selection checkboxes." },
      { name: "emptyState / caption", type: "HollowChild", default: "-", description: "Shown when rows is empty, and table caption." },
      { name: "id / style", type: "-", default: "generated", description: "Id prefix and style overrides. Cells read row[key] when cell is omitted." },
    ],
    example: `type Member = { id: string; name: string; role: string };

const columns: DataTableColumn<Member>[] = [
  { key: "name", header: "Name", flex: 1 },
  { key: "role", header: "Role", width: 120 },
];

const [selected, setSelected] = useState<DataTableKey[]>([]);

<DataTable
  columns={columns}
  rows={members}
  rowKey={(row) => row.id}
  selectionMode="multiple"
  selectedKeys={selected}
  onSelectionChange={setSelected}
  isRowDisabled={(row) => row.role === "Owner"}
  onRowClick={(row) => openMember(row)}
  emptyState={<Text>No members yet.</Text>}
/>`,
    preview: `<table class="pv-table" style="max-width:380px">
  <thead><tr><th style="width:30px"><span class="pv-check indet"></span></th><th>Name</th><th>Role</th></tr></thead>
  <tbody>
    <tr class="sel"><td><span class="pv-check on"></span></td><td>Ada Lovelace</td><td>Admin</td></tr>
    <tr><td><span class="pv-check on"></span></td><td>Grace Hopper</td><td>Editor</td></tr>
    <tr><td><span class="pv-check"></span></td><td>Alan Turing</td><td>Owner</td></tr>
  </tbody>
</table>`,
    notes: [
      "Ids are deterministic: <code>&lt;id&gt;-header</code>, <code>&lt;id&gt;-row-&lt;key&gt;</code>, <code>&lt;id&gt;-select-all</code>, <code>&lt;id&gt;-select-&lt;key&gt;</code>.",
      "Omit <code>cell</code> to render <code>row[column.key]</code> as text. The select-all checkbox shows the mixed state while only some selectable rows are checked.",
    ],
  },

  /* ------------------------------------------------------------------ */
  /* Pickers                                                             */
  /* ------------------------------------------------------------------ */
  {
    id: "calendar",
    name: "Calendar",
    kind: "component",
    category: "pickers",
    summary: "A month grid for picking a date, with min/max bounds, configurable week start and clickable day cells.",
    imports: ["Calendar"],
    props: [
      { name: "selected", type: "string", default: "-", description: "Selected date as YYYY-MM-DD." },
      { name: "onSelect", type: "(value: string) => void", default: "-", description: "Called with the clicked date (YYYY-MM-DD)." },
      { name: "defaultMonth", type: "Date | string", default: "selected date or today", description: "Month shown first." },
      { name: "minDate / maxDate", type: "Date | string", default: "-", description: "Selectable range bounds." },
      { name: "weekStartsOn", type: "number", default: "0", description: "First weekday column (0 = Sunday)." },
      { name: "onRequestClose", type: "() => void", default: "-", description: "Called when the grid asks to close (for example after picking in a popup)." },
      { name: "disabled", type: "boolean", default: "false", description: "Disables all days." },
      { name: "id / style", type: "-", default: "generated", description: "Id prefix and style overrides. Day cells have ids <id>-day-YYYY-MM-DD." },
    ],
    example: `const [date, setDate] = useState("2026-03-14");

<Column gap={8}>
  <Calendar selected={date} onSelect={setDate} minDate="2026-01-01" maxDate="2026-12-31" />
  <Text style={{ color: "#737373" }}>Selected: {date}</Text>
</Column>`,
    preview: `<div class="pv-picker">
  <div class="pv-picker-head"><span>March 2026</span><span class="pv-picker-nav"><span>&lt;</span><span>&gt;</span></span></div>
  <div class="pv-picker-grid">
    <span class="wd">Su</span><span class="wd">Mo</span><span class="wd">Tu</span><span class="wd">We</span><span class="wd">Th</span><span class="wd">Fr</span><span class="wd">Sa</span>
    <span class="day dim">1</span><span class="day">2</span><span class="day">3</span><span class="day">4</span><span class="day">5</span><span class="day">6</span><span class="day">7</span>
    <span class="day">8</span><span class="day">9</span><span class="day">10</span><span class="day">11</span><span class="day">12</span><span class="day">13</span><span class="day sel">14</span>
    <span class="day">15</span><span class="day">16</span><span class="day">17</span><span class="day today">18</span><span class="day">19</span><span class="day">20</span><span class="day">21</span>
    <span class="day">22</span><span class="day">23</span><span class="day">24</span><span class="day">25</span><span class="day">26</span><span class="day">27</span><span class="day">28</span>
    <span class="day">29</span><span class="day">30</span><span class="day">31</span><span class="day dim">1</span><span class="day dim">2</span><span class="day dim">3</span><span class="day dim">4</span>
  </div>
</div>`,
    notes: [
      "Days outside <code>minDate</code>/<code>maxDate</code> are disabled and skipped by keyboard navigation.",
      "The static mockup above is an approximation; in the app the selected day uses the theme primary colour and today gets an outline.",
    ],
  },
  {
    id: "date-picker",
    name: "DatePicker",
    kind: "component",
    category: "pickers",
    summary: "A date field that opens a floating Calendar popup. The popup is positioned above surrounding content, so adjacent layout (for example a slider below it) does not move when it opens.",
    imports: ["DatePicker"],
    props: [
      { name: "value", type: "string", default: "-", description: "Current date as YYYY-MM-DD (required)." },
      { name: "onChange", type: "(value: string) => void", default: "-", description: "Called when a day is picked (required)." },
      { name: "placeholder", type: "string", default: "\"Pick a date\"", description: "Text shown when value is empty." },
      { name: "disabled", type: "boolean", default: "false", description: "Disables the field." },
      { name: "width", type: "number", default: "210", description: "Trigger width in pixels." },
      { name: "minDate / maxDate", type: "Date | string", default: "-", description: "Selectable range bounds." },
      { name: "weekStartsOn", type: "number", default: "0", description: "First weekday column (0 = Sunday)." },
      { name: "triggerStyle / popupStyle", type: "Record<string, unknown>", default: "-", description: "Style overrides for the field and the popup panel." },
      { name: "ref / id / style", type: "-", default: "generated", description: "Node handle, id and style overrides." },
    ],
    example: `const [due, setDue] = useState("");

<Column gap={14} style={{ width: 280 }}>
  <DatePicker value={due} onChange={setDue} minDate="2026-01-01" />
  <Slider value={progress} onChange={setProgress} />
</Column>`,
    preview: `<div style="display:flex;flex-direction:column;gap:7px;width:220px;font-family:var(--font-sans);font-size:.82rem">
  <div style="display:flex;align-items:center;justify-content:space-between;height:36px;padding:0 11px;border:1px solid #0a0a0a;border-radius:8px;background:#fff;color:#0a0a0a;box-shadow:0 0 0 3px rgba(10,10,10,.08)"><span>Mar 14, 2026</span><span style="color:#737373;font-size:.7rem">calendar</span></div>
  <span style="font-size:.72rem;color:#737373">Popup opens as a floating layer above the page.</span>
</div>`,
    notes: [
      "The calendar popup is <code>position: absolute</code> in a floating layer, not part of the column flow: opening it never pushes or shifts neighbouring controls such as a Slider.",
      "Picking a day updates <code>value</code> (YYYY-MM-DD) and closes the popup; Escape closes it without changing the value.",
    ],
  },
  {
    id: "date-time-picker",
    name: "DateTimePicker",
    kind: "component",
    category: "pickers",
    summary: "A picker that combines the calendar with a time selector, in date-only, time-only or combined mode.",
    imports: ["DateTimePicker", "formatPickerDate"],
    props: [
      { name: "value", type: "string", default: "-", description: "Current value. Combined mode uses YYYY-MM-DD HH:mm." },
      { name: "onChange", type: "(value: string) => void", default: "-", description: "Called when the value changes (required)." },
      { name: "mode", type: "\"date\" | \"time\" | \"datetime\"", default: "\"datetime\"", description: "Which parts are selectable." },
      { name: "label", type: "HollowChild", default: "-", description: "Label rendered above the field." },
      { name: "placeholder / triggerLabel", type: "string / HollowChild", default: "-", description: "Field placeholder and trigger button content." },
      { name: "minDate / maxDate", type: "Date | string", default: "-", description: "Selectable range bounds." },
      { name: "weekStartsOn / weekdayLabels", type: "number / string[]", default: "0 / Su..Sa", description: "Calendar column start and labels." },
      { name: "formatMonth / formatDate", type: "functions", default: "-", description: "Customize the month header and day cell formatting." },
      { name: "minuteStep", type: "number", default: "5", description: "Minute increment in the time list." },
      { name: "timeFormat", type: "\"12h\" | \"24h\"", default: "\"24h\"", description: "Time selector format." },
      { name: "disabled / id / style", type: "-", default: "false", description: "Field state and style overrides." },
    ],
    example: `const [when, setWhen] = useState("");

<DateTimePicker
  value={when}
  onChange={setWhen}
  mode="datetime"
  label="Publish at"
  minDate="2026-01-01"
  minuteStep={15}
  timeFormat="24h"
/>`,
    preview: `<div style="display:flex;flex-direction:column;gap:7px;width:240px;font-family:var(--font-sans);font-size:.82rem">
  <span class="pv-field-label">Publish at</span>
  <div style="display:flex;align-items:center;justify-content:space-between;height:36px;padding:0 11px;border:1px solid #e5e5e5;border-radius:8px;background:#fff;color:#0a0a0a"><span>Mar 14, 2026, 09:30</span><span style="color:#737373;font-size:.7rem">v</span></div>
  <span style="font-size:.72rem;color:#737373">Calendar and time list open in a floating popup.</span>
</div>`,
    notes: [
      "<code>formatPickerDate(date, mode)</code> formats a Date the same way the picker does if you need to render the value elsewhere.",
      "Like DatePicker, the popup floats above surrounding content.",
    ],
  },
  /* ------------------------------------------------------------------ */
  /* Media                                                               */
  /* ------------------------------------------------------------------ */
  {
    id: "audio",
    name: "Audio",
    kind: "component",
    category: "media",
    summary: "Audio playback using the native Windows engine (Media Foundation), GStreamer on Linux, or FFmpeg tools on other Bun hosts. Headless by default, or pass a render function to build your own controls.",
    imports: ["Audio"],
    props: [
      { name: "src", type: "string", default: "-", description: "Local path, file:// URL, bundled asset, data URL or remote URL (required)." },
      { name: "autoPlay", type: "boolean", default: "false", description: "Start playing as soon as the player is ready." },
      { name: "loop", type: "boolean", default: "false", description: "Restart when playback reaches the end." },
      { name: "muted", type: "boolean", default: "false", description: "Start muted." },
      { name: "volume", type: "number", default: "1", description: "Volume from 0 to 1." },
      { name: "startTime", type: "number", default: "0", description: "Initial playback position in seconds." },
      { name: "children", type: "HollowChild | ((player: MediaPlayerApi) => HollowChild)", default: "-", description: "Optional visible controls. The render function receives play/pause/togglePlay/stop, seek/seekBy, setVolume/setMuted/toggleMute/setLoop and status." },
      { name: "onPlay / onPause / onEnded / onError / onTimeUpdate / onStateChange", type: "(status: MediaStatus) => void", default: "-", description: "Playback callbacks." },
      { name: "id / className", type: "string", default: "-", description: "Element id and class name." },
    ],
    example: `<Audio src="/music/ambient.mp3" volume={0.6} loop>
  {(player) => (
    <Row gap={8} style={{ alignItems: "center" }}>
      <Button size="sm" onClick={player.togglePlay}>
        {player.status.playing ? "Pause" : "Play"}
      </Button>
      <Text style={{ color: "#737373" }}>
        {formatMediaTime(player.status.position)} / {formatMediaTime(player.status.duration)}
      </Text>
    </Row>
  )}
</Audio>`,
    preview: `<div style="display:flex;align-items:center;gap:10px;padding:10px 12px;border:1px solid #e5e5e5;border-radius:10px;background:#fff;width:100%;max-width:320px;font-family:var(--font-sans)">
  <span class="pv-btn default sm">Play</span>
  <div class="pv-progress" style="flex:1"><i style="width:36%"></i></div>
  <span style="font-family:var(--font-mono);font-size:.7rem;color:#737373">1:12</span>
</div>`,
    notes: [
      "With no children the component is headless and only runs the player; use <code>useMediaPlayer(options)</code> directly if you need playback state outside JSX.",
      "On Windows the native engine (Media Foundation) is used and on Linux GStreamer 1.0 plays through the default audio sink (no FFmpeg CLI tools). Linux installers include the GStreamer runtime: the <code>.deb</code> depends on the GStreamer packages and the AppImage bundles the runtime and codec plugins. On other Bun hosts the FFmpeg CLI pair (<code>ffplay</code>/<code>ffprobe</code>) must be on PATH; where no backend exists the player reports the unsupported status.",
    ],
  },
  {
    id: "video",
    name: "Video",
    kind: "component",
    category: "media",
    summary: "Video playback with a YouTube-style control bar (seek track, play, mute, time, fullscreen) that auto-hides during autoplay until hovered or focused.",
    imports: ["Video"],
    props: [
      { name: "src", type: "string", default: "-", description: "Video source (path, file:// URL, bundled asset, data URL or remote URL) (required)." },
      { name: "width / height", type: "number", default: "480 / 270", description: "Box size in pixels." },
      { name: "poster / alt", type: "string", default: "-", description: "Image shown before the first frame and its alt text." },
      { name: "controls", type: "boolean | ((api: VideoControlsApi) => HollowChild)", default: "true", description: "true shows the built-in bar, false hides it, a function replaces it with custom controls." },
      { name: "autoHideControls", type: "boolean", default: "true when autoPlay", description: "Hide the bar unless the video is hovered or focus is inside it." },
      { name: "autoPlay / loop / muted / volume / startTime", type: "-", default: "same as Audio", description: "Playback options shared with Audio." },
      { name: "controlColors", type: "Partial<VideoControlColors>", default: "DEFAULT_VIDEO_CONTROL_COLORS", description: "Colour overrides for the bar." },
      { name: "controlsStyle / buttonsStyle / buttonStyle / progressStyle", type: "-", default: "-", description: "Style overrides for the bar, button row, pills and seek bar." },
      { name: "onFullscreenChange", type: "(fullscreen: boolean) => void", default: "-", description: "Called when this video enters or leaves fullscreen." },
      { name: "callbacks / id / className", type: "-", default: "-", description: "Playback callbacks shared with Audio." },
    ],
    example: `<Video
  src="/videos/demo.mp4"
  width={520}
  height={292}
  poster="/images/demo-poster.png"
  controls
  onFullscreenChange={(active) => setWatching(active)}
/>`,
    preview: `<div style="width:100%;max-width:320px;font-family:var(--font-sans)">
  <div style="position:relative;height:150px;border-radius:10px;overflow:hidden;background:linear-gradient(135deg,#1e1b4b,#4f46e5 60%,#0ea5e9)">
    <div style="position:absolute;inset:0;display:grid;place-items:center"><span style="width:42px;height:42px;border-radius:99px;background:rgba(0,0,0,.55);display:grid;place-items:center;color:#fff;font-size:.9rem;padding-left:3px">&#9654;</span></div>
    <div style="position:absolute;left:0;right:0;bottom:0;padding:22px 10px 8px;background:linear-gradient(transparent,rgba(0,0,0,.72));display:flex;flex-direction:column;gap:6px">
      <div style="height:4px;border-radius:99px;background:rgba(255,255,255,.3);position:relative"><i style="position:absolute;left:0;top:0;bottom:0;width:42%;border-radius:99px;background:#fff;display:block"></i><b style="position:absolute;left:42%;top:50%;width:10px;height:10px;margin:-5px 0 0 -5px;border-radius:99px;background:#fff"></b></div>
      <div style="display:flex;gap:6px;align-items:center">
        <span style="font-size:.62rem;font-weight:650;padding:3px 8px;border-radius:99px;background:rgba(0,0,0,.55);color:#fff">Play</span>
        <span style="font-size:.62rem;font-weight:650;padding:3px 8px;border-radius:99px;background:rgba(0,0,0,.55);color:#fff">Mute</span>
        <span style="font-size:.62rem;font-weight:650;padding:3px 8px;border-radius:99px;background:rgba(0,0,0,.55);color:#fff">0:42</span>
        <span style="margin-left:auto;font-size:.62rem;font-weight:650;padding:3px 8px;border-radius:99px;background:rgba(0,0,0,.55);color:#fff">Full</span>
      </div>
    </div>
  </div>
</div>`,
    notes: [
      "Keyboard: when the video has focus, Space/Enter toggles play, the arrow keys seek 5 seconds, F toggles fullscreen and Escape exits fullscreen.",
      "Fullscreen makes this video a fixed viewport overlay and asks the window backend to go fullscreen. Only one video can own fullscreen at a time; unmounting it exits fullscreen.",
      "With <code>controls={false}</code> no control elements or Tab stops are rendered. With a custom controls function, wire <code>api.activeHandlers</code> onto your focusable controls so focus keeps the bar visible.",
      "Video frames arrive as image frames through the media host. On Windows video is silent (audio comes from the native audio path); on Linux GStreamer plays the video's audio track too (requires GStreamer 1.0 runtime plugins). A missing codec is reported by name with the package install hint, <code>bun run build</code> installs the common runtime codec packages automatically, and Linux installers carry the GStreamer runtime (the <code>.deb</code> declares the GStreamer and codec packages, the AppImage bundles GStreamer and its plugin libraries).",
    ],
  },
  {
    id: "fullscreen",
    name: "Fullscreen helpers",
    kind: "function",
    category: "media",
    summary: "Shared window fullscreen state: a native window switch on Windows and Linux, plus the fixed-overlay fallback used by <code>&lt;Video&gt;</code>.",
    imports: ["useFullscreen", "setFullscreen", "toggleFullscreen", "isFullscreen", "isFullscreenSupported", "getFullscreenOwner"],
    props: [
      { name: "useFullscreen()", type: "FullscreenApi", default: "-", description: "Reactive { fullscreen, owner, supported, setFullscreen(next), toggleFullscreen() }." },
      { name: "setFullscreen(next, owner?)", type: "boolean", default: "-", description: "Requests fullscreen on or off for an owner tag (e.g. \"player\"). Returns whether the request was applied." },
      { name: "toggleFullscreen(owner?)", type: "boolean", default: "-", description: "Toggles fullscreen for the owner." },
      { name: "isFullscreen() / getFullscreenOwner()", type: "boolean / string | null", default: "-", description: "Non-reactive reads of the shared state." },
      { name: "isFullscreenSupported()", type: "boolean", default: "-", description: "True when the window backend can switch the OS window itself (Android and stubs cannot)." },
    ],
    example: `function Player() {
  const full = useFullscreen();
  return (
    <Button size="sm" variant="outline" onClick={() => full.toggleFullscreen("player")}>
      {full.fullscreen ? "Exit fullscreen" : "Fullscreen"}
    </Button>
  );
}`,
    preview: `<div style="display:flex;align-items:center;gap:12px;padding:10px 12px;border:1px solid #e5e5e5;border-radius:10px;background:#0f1118;color:#fafafa;width:100%;max-width:300px;font-family:var(--font-sans);font-size:.78rem">
  <span style="display:inline-grid;place-items:center;width:26px;height:26px;border-radius:7px;background:rgba(255,255,255,.12);font-size:.8rem">&#x26F6;</span>
  <span style="flex:1">Video fullscreen active</span>
  <span style="font-size:.64rem;font-weight:650;padding:3px 8px;border-radius:99px;background:rgba(255,255,255,.14)">Esc to exit</span>
</div>`,
    notes: [
      "The native backend switches the OS window itself on Windows and Linux (EWMH <code>_NET_WM_STATE_FULLSCREEN</code>); Android and the test stub report unsupported and rely on the fixed viewport overlay.",
    ],
  },

  /* ------------------------------------------------------------------ */
  /* Motion & gestures                                                   */
  /* ------------------------------------------------------------------ */
  {
    id: "motion",
    name: "Motion",
    kind: "component",
    category: "motion",
    summary: "Declarative enter, exit, animate and layout (FLIP) transitions. Motion is applied at paint time only, so animating opacity, offset, scale or rotation never re-runs components or layout.",
    imports: ["Motion"],
    props: [
      { name: "show", type: "boolean", default: "true", description: "Whether the element is shown. Flipping it plays enter or exit." },
      { name: "enter", type: "MotionTarget", default: "-", description: "Paint values the element starts from when entering." },
      { name: "exit", type: "MotionTarget", default: "-", description: "Paint values the element animates to while hiding." },
      { name: "animate", type: "MotionTarget", default: "-", description: "Resting paint values while shown; changes animate in place." },
      { name: "transition", type: "MotionTransition | { enter?, exit?, animate?, layout? }", default: "{ duration: 240, easing: \"ease-out\" }", description: "Duration/delay in ms (scaled by the animation scale) and easing name or function." },
      { name: "layout", type: "boolean | MotionTransition", default: "false", description: "FLIP layout animation when the element moves or resizes." },
      { name: "onExitComplete", type: "() => void", default: "-", description: "Called once when an exit finishes and the element is removed or hidden." },
      { name: "keepMounted", type: "boolean", default: "false", description: "Keep the host element mounted with display: none while hidden." },
      { name: "as", type: "string", default: "\"box\"", description: "Host element to render (box, row, column...). Other props go to it." },
    ],
    example: `// MotionTarget keys: opacity, x, y, scale, scaleX, scaleY, rotate
// (x/y are window pixels, rotate is degrees, defaults are 1 / 0).
<Motion
  show={saved}
  enter={{ opacity: 0, y: 12, scale: 0.98 }}
  animate={{ opacity: 1, y: 0, scale: 1 }}
  exit={{ opacity: 0, y: -8, scale: 0.98 }}
  transition={{ duration: 220, easing: "ease-out" }}
  onExitComplete={() => setSaved(false)}
>
  <Card style={{ width: 280 }}>
    <CardTitle>Saved</CardTitle>
    <CardDescription>Your changes are stored locally.</CardDescription>
  </Card>
</Motion>`,
    preview: `<div style="position:relative;width:100%;max-width:330px;height:112px">
  <div class="pv-card" style="position:absolute;left:34px;top:22px;width:230px;opacity:.14;transform:translateY(10px) scale(.95)"><div class="pv-card-title">Saved</div><div class="pv-card-desc">Your changes are stored locally.</div></div>
  <div class="pv-card" style="position:absolute;left:17px;top:11px;width:230px;opacity:.38;transform:translateY(5px) scale(.975)"><div class="pv-card-title">Saved</div><div class="pv-card-desc">Your changes are stored locally.</div></div>
  <div class="pv-card" style="position:absolute;left:0;top:0;width:230px"><div class="pv-card-title">Saved</div><div class="pv-card-desc">Your changes are stored locally.</div></div>
</div>`,
    notes: [
      "Tracks are keyed by render path, so give list items stable <code>key</code>s to keep each element's animation attached to the right node.",
      "A <code>rotate</code> value of <code>360</code> spins once; combine <code>scaleX</code>/<code>scaleY</code> with <code>scale</code> for per-axis squash and stretch.",
      "Reduced motion makes durations zero (transitions snap) and the animation scale multiplies durations. See <a href=\"#motion-preferences\">motion preferences</a>.",
      "Overlays opened inside a <code>Motion</code> inherit its opacity and transform chain.",
    ],
  },
  {
    id: "use-animated-value",
    name: "useAnimatedValue, Easing",
    kind: "hook",
    category: "motion",
    summary: "Tweens a number toward a target on host timers and returns the eased value for rendering. Also exports <code>Easing</code>, <code>lerp</code> and <code>mixColor</code> for custom tweens.",
    imports: ["useAnimatedValue", "Easing", "lerp", "mixColor"],
    props: [
      { name: "target", type: "number", default: "-", description: "Value to animate toward." },
      { name: "options.duration", type: "number", default: "200", description: "Milliseconds for the tween. 0 jumps straight to the target." },
      { name: "options.easing", type: "(t: number) => number", default: "Easing.easeOut", description: "Timing function. Easing offers linear, easeIn, easeOut and easeInOut." },
      { name: "options.frameMs", type: "number", default: "16", description: "Frame interval in milliseconds." },
      { name: "lerp(from, to, t)", type: "number", default: "-", description: "Linear interpolation between two numbers." },
      { name: "mixColor(from, to, t)", type: "string", default: "-", description: "Blends two hex colours and returns a hex colour." },
    ],
    example: `const [target, setTarget] = useState(0);
const value = useAnimatedValue(target, { duration: 300, easing: Easing.easeOut });

<Column gap={10} style={{ width: 260 }}>
  <Text style={{ fontSize: 30, fontWeight: 700 }}>{Math.round(value)}</Text>
  <Progress value={value} max={1000} label="Animated progress" />
  <Row gap={8}>
    <Button size="sm" variant="outline" onClick={() => setTarget((n) => Math.max(0, n - 250))}>-250</Button>
    <Button size="sm" onClick={() => setTarget((n) => Math.min(1000, n + 250))}>+250</Button>
  </Row>
</Column>`,
    preview: `<div class="pv-col" style="max-width:280px">
  <div style="font-family:var(--font-sans);font-size:1.7rem;font-weight:700;letter-spacing:-.03em;color:#0a0a0a;font-variant-numeric:tabular-nums">750</div>
  <div class="pv-progress"><i></i></div>
  <div class="pv-row"><span class="pv-btn outline sm">-250</span><span class="pv-btn default sm">+250</span></div>
</div>`,
    notes: [
      "The tween uses host timers and respects the motion preferences (reduced motion jumps straight to the target).",
      "This hook re-renders the component each frame. For movement, opacity, scale or rotation prefer <code>&lt;Motion&gt;</code>, which only repaints.",
    ],
  },
  {
    id: "use-drag",
    name: "useDrag",
    kind: "hook",
    category: "motion",
    summary: "Drives paint-stage translation of a single element from pointer drags, with axis locking, constraining, inertia and snap-back.",
    imports: ["useDrag"],
    props: [
      { name: "axis", type: "\"both\" | \"x\" | \"y\"", default: "\"both\"", description: "Axis the gesture may move along." },
      { name: "constrain", type: "(point: { x, y }) => { x, y }", default: "-", description: "Clamps or transforms the absolute paint offset." },
      { name: "inertia", type: "boolean", default: "false", description: "Continue with a decelerating glide after release (usePan defaults true)." },
      { name: "inertiaDeceleration / minVelocity", type: "number", default: "2000 / 60", description: "Deceleration in px/s² and the minimum release speed that triggers inertia." },
      { name: "snapBack", type: "boolean | MotionTarget", default: "-", description: "Animate back to rest (true = { x: 0, y: 0 }) or to the given target after release." },
      { name: "transition", type: "MotionTransition", default: "320ms ease-out", description: "Transition for snap-back and API animations." },
      { name: "onStart / onMove / onEnd", type: "(values, deltaOrVelocity) => void", default: "-", description: "Gesture callbacks." },
      { name: "disabled", type: "boolean", default: "false", description: "Turns the gesture off." },
      { name: "returns: ref, bind, isDragging(), values(), set(values, animate?), reset(animate?)", type: "DragApi", default: "-", description: "Attach ref and spread bind onto the host element: <box ref={drag.ref} {...drag.bind} />." },
    ],
    example: `const drag = useDrag({
  axis: "x",
  constrain: ({ x }) => ({ x: Math.max(-80, Math.min(80, x)), y: 0 }),
  snapBack: true,
  onEnd: (values, velocity) => console.log("released at", values.x, velocity.x),
});

<box
  ref={drag.ref}
  {...drag.bind}
  style={{
    width: 104,
    height: 72,
    borderRadius: 14,
    flex: "none",
    background: "#4f46e5",
    cursor: drag.isDragging() ? "grabbing" : "grab",
    alignItems: "center",
    justifyContent: "center",
  }}
>
  <text style={{ color: "#ffffff", fontWeight: 600 }}>Drag me</text>
</box>`,
    preview: `<div style="position:relative;width:100%;max-width:300px;height:92px">
  <div style="position:absolute;left:0;top:10px;width:104px;height:70px;border-radius:14px;border:1.5px dashed #c7d2fe;background:#f5f3ff"></div>
  <div style="position:absolute;left:62px;top:12px;width:104px;height:70px;border-radius:14px;background:linear-gradient(140deg,#4f46e5,#7c3aed);box-shadow:0 14px 24px -12px rgba(79,70,229,.65);display:grid;place-items:center;color:#fff;font-family:var(--font-sans);font-size:.8rem;font-weight:650;transform:rotate(-2deg)">Drag me</div>
</div>`,
    notes: [
      "Absolute pointer coordinates are captured at mouse-down, so the element can move under the pointer while it is being dragged without the gesture drifting.",
      "The gesture is local to the focused/pressed element: press the element first, then move the pointer. <code>values()</code> reports the live paint values at any time.",
    ],
  },
  {
    id: "use-pan",
    name: "usePan",
    kind: "hook",
    category: "motion",
    summary: "Like <code>useDrag</code> but tuned for panning surfaces: inertia is on by default, and hovering wheel/trackpad scrolling pans the element too.",
    imports: ["usePan"],
    props: [
      { name: "wheel", type: "boolean", default: "true", description: "Pan with wheel/trackpad while hovering." },
      { name: "wheelStep", type: "number", default: "48", description: "Pixels panned per wheel notch." },
      { name: "inertia", type: "boolean", default: "true", description: "Glide after release." },
      { name: "axis / constrain / inertiaDeceleration / minVelocity / snapBack / transition / disabled", type: "same as useDrag", default: "-", description: "See useDrag." },
      { name: "onStart / onMove / onEnd", type: "callbacks", default: "-", description: "Gesture callbacks." },
      { name: "returns: ref, bind (includes onWheel), isDragging(), values(), set(), reset()", type: "PanApi", default: "-", description: "Attach ref and spread bind onto the element." },
    ],
    example: `const pan = usePan({ axis: "x", wheelStep: 36 });

<box
  ref={pan.ref}
  {...pan.bind}
  style={{
    flex: "none",
    cursor: pan.isDragging() ? "grabbing" : "grab",
  }}
>
  <Row gap={12}>
    {cards.map((card) => (
      <box key={card.id} style={{ width: 132, height: 84, borderRadius: 12, background: "#4f46e5", flex: "none" }}>
        <text style={{ color: "#ffffff", padding: 10, fontWeight: 600 }}>{card.title}</text>
      </box>
    ))}
  </Row>
</box>`,
    preview: `<div style="width:100%;max-width:320px;overflow:hidden;border-radius:10px;border:1px solid #e5e5e5;background:#fafafa;padding:10px 0 10px 10px">
  <div style="display:flex;gap:10px;transform:translateX(-26px)">
    <div style="width:120px;flex:none;height:78px;border-radius:10px;background:linear-gradient(140deg,#4f46e5,#7c3aed);padding:10px;color:#fff;font-family:var(--font-sans);font-size:.76rem;font-weight:650;box-sizing:border-box">Inbox</div>
    <div style="width:120px;flex:none;height:78px;border-radius:10px;background:linear-gradient(140deg,#0f172a,#334155);padding:10px;color:#fff;font-family:var(--font-sans);font-size:.76rem;font-weight:650;box-sizing:border-box">Roadmap</div>
    <div style="width:120px;flex:none;height:78px;border-radius:10px;background:linear-gradient(140deg,#0d9488,#0891b2);padding:10px;color:#fff;font-family:var(--font-sans);font-size:.76rem;font-weight:650;box-sizing:border-box">Design</div>
  </div>
</div>`,
    notes: [
      "Because <code>bind</code> includes <code>onWheel</code>, the element receives wheel events while hovered and consumes them as pan movement (returning <code>true</code> stops the window from scrolling).",
      "Use <code>constrain</code> to clamp the offset to the content bounds so the surface cannot be panned out of view.",
    ],
  },
  {
    id: "use-pinch",
    name: "usePinch",
    kind: "hook",
    category: "motion",
    summary: "Opt-in zoom: wheel/trackpad notches over the element scale it in paint, and custom two-finger pinch tracking can drive the same API.",
    imports: ["usePinch"],
    props: [
      { name: "min / max", type: "number", default: "0.25 / 4", description: "Scale limits." },
      { name: "sensitivity", type: "number", default: "0.02", description: "Multiplicative sensitivity per wheel notch." },
      { name: "transition", type: "MotionTransition", default: "200ms ease-out", description: "Transition for animated setScale/reset." },
      { name: "onChange / onStart / onEnd", type: "(values) => void", default: "-", description: "Gesture callbacks." },
      { name: "disabled", type: "boolean", default: "false", description: "Turns the gesture off." },
      { name: "returns: ref, bind ({ onWheel }), active(), scale(), setScale(n, animate?), applyFactor(f, animate?), begin(), end(), reset(animate?)", type: "PinchApi", default: "-", description: "Attach ref and spread bind onto the element; call begin()/applyFactor()/end() for real two-finger pinch input." },
    ],
    example: `const pinch = usePinch({
  min: 0.5,
  max: 3,
  onChange: (values) => setZoom(values.scale),
});

<Column gap={8}>
  <box ref={pinch.ref} {...pinch.bind} style={{ flex: "none" }}>
    <Image src={photo} width={220} height={140} alt="Preview" />
  </box>
  <Row gap={8} style={{ alignItems: "center" }}>
    <Text style={{ color: "#737373" }}>Zoom: {zoom.toFixed(1)}x</Text>
    <Button size="sm" variant="outline" onClick={() => pinch.reset()}>Reset</Button>
  </Row>
</Column>`,
    preview: `<div style="position:relative;width:220px;height:124px;border-radius:12px;overflow:hidden;background:linear-gradient(135deg,#818cf8,#4f46e5 55%,#0ea5e9)">
  <div style="position:absolute;inset:0;background:repeating-linear-gradient(45deg,rgba(255,255,255,.09) 0 10px,transparent 10px 20px)"></div>
  <span style="position:absolute;top:8px;left:8px;font-family:var(--font-mono);font-size:.68rem;padding:3px 8px;border-radius:99px;background:rgba(0,0,0,.5);color:#fff">1.6x</span>
  <span style="position:absolute;right:8px;bottom:8px;width:18px;height:18px;border-right:2px solid #fff;border-bottom:2px solid #fff;border-bottom-right-radius:4px;opacity:.85"></span>
  <span style="position:absolute;left:8px;bottom:8px;width:18px;height:18px;border-left:2px solid #fff;border-bottom:2px solid #fff;border-bottom-left-radius:4px;opacity:.85"></span>
</div>`,
    notes: [
      "Wheel/trackpad notches zoom only while hovering the element and are consumed by the gesture; plain wheel scrolling elsewhere is unchanged.",
      "Pair <code>begin()</code>, <code>applyFactor(factor)</code> and <code>end()</code> with your own two-finger gesture source when the host reports one.",
    ],
  },
  {
    id: "spring",
    name: "spring, springEasing",
    kind: "function",
    category: "motion",
    summary: "Builds a physically-timed transition (for example for a bouncy <code>Motion</code> or snap-back) from stiffness, damping and mass.",
    imports: ["spring", "springEasing"],
    props: [
      { name: "stiffness", type: "number", default: "180", description: "Spring stiffness." },
      { name: "damping", type: "number", default: "24", description: "Damping coefficient; lower values overshoot more." },
      { name: "mass", type: "number", default: "1", description: "Moving mass." },
      { name: "restDelta", type: "number", default: "0.002", description: "Normalized rest threshold used to estimate settle time." },
      { name: "spring(options)", type: "MotionTransition", default: "-", description: "Returns { duration, easing } where easing is the spring curve." },
      { name: "springEasing(options)", type: "(t: number) => number", default: "-", description: "Just the easing function, for use in your own timers." },
    ],
    example: `const pop = spring({ stiffness: 220, damping: 14, mass: 1 });

<Motion
  show={open}
  enter={{ opacity: 0, scale: 0.8 }}
  animate={{ opacity: 1, scale: 1 }}
  exit={{ opacity: 0, scale: 0.8 }}
  transition={pop}
>
  <Badge>Saved</Badge>
</Motion>`,
    preview: `<div style="display:flex;align-items:flex-end;gap:8px;height:64px;font-family:var(--font-mono);font-size:.64rem;color:#737373">
  <span style="width:10px;height:10px;border-radius:99px;background:#c7d2fe;display:block"></span>
  <span style="width:10px;height:30px;border-radius:99px;background:#a5b4fc;display:block"></span>
  <span style="width:10px;height:52px;border-radius:99px;background:#818cf8;display:block"></span>
  <span style="width:10px;height:40px;border-radius:99px;background:#6366f1;display:block"></span>
  <span style="width:10px;height:48px;border-radius:99px;background:#4f46e5;display:block"></span>
  <span style="width:10px;height:46px;border-radius:99px;background:#4338ca;display:block"></span>
  <span style="margin-left:6px">overshoot, settle, rest</span>
</div>`,
    notes: [
      "The returned duration approximates the settle time from the spring parameters so the paint-stage animation scheduler knows when to stop.",
      "Pass a spring as <code>transition</code> or inside <code>snapBack</code>'s <code>transition</code> for drag release effects.",
    ],
  },
  {
    id: "motion-preferences",
    name: "Reduced motion & animation scale",
    kind: "hook",
    category: "motion",
    summary: "Runtime motion preferences: a reduced-motion flag that zeroes animation durations and an animation scale that multiplies them. Components and CSS media queries honour the same settings.",
    imports: ["useReducedMotion", "useAnimationScale", "useMotionPreferences", "getReducedMotion", "getAnimationScale", "getMotionTimeScale", "setReducedMotion", "setAnimationScale", "configureMotionPreferences", "subscribeMotionPreferences", "matchMotionPreference", "rewriteReducedMotionCss"],
    props: [
      { name: "useReducedMotion()", type: "boolean", default: "-", description: "Reactive reduced-motion flag." },
      { name: "useAnimationScale()", type: "number", default: "-", description: "Reactive scale clamped to 0..10 (1 = normal speed)." },
      { name: "useMotionPreferences()", type: "{ reducedMotion, animationScale }", default: "-", description: "Both values in one hook." },
      { name: "getReducedMotion() / getAnimationScale() / getMotionTimeScale()", type: "boolean / number / number", default: "-", description: "Non-reactive reads. Time scale is 0 when reduced, else the animation scale." },
      { name: "setReducedMotion(value)", type: "boolean | null", default: "-", description: "Overrides the flag; null returns to the host default." },
      { name: "setAnimationScale(scale)", type: "number | null", default: "-", description: "Overrides the animation scale (clamped 0..10); null returns to the host default." },
      { name: "configureMotionPreferences({ reducedMotion?, animationScale? })", type: "void", default: "-", description: "Sets the host defaults (seeded from HOLLOW_REDUCED_MOTION / HOLLOW_ANIMATION_SCALE or the QuickJS bridge's reducedMotion / animationScale properties)." },
      { name: "subscribeMotionPreferences(listener)", type: "() => void", default: "-", description: "Notified whenever a preference changes; returns an unsubscribe." },
      { name: "matchMotionPreference(query)", type: "boolean", default: "-", description: "Evaluates prefers-reduced-motion media queries against the flag (also used by matchMediaQuery)." },
      { name: "rewriteReducedMotionCss(css, reduced)", type: "string", default: "-", description: "Rewrites @media blocks that mention prefers-reduced-motion before CSS reaches the native engine." },
    ],
    example: `function MotionSettings() {
  const reduced = useReducedMotion();
  const scale = useAnimationScale();
  return (
    <Column gap={10} style={{ width: 280 }}>
      <Switch checked={reduced} onChange={(next) => setReducedMotion(next)}>
        Reduce motion
      </Switch>
      <Slider
        value={scale}
        onChange={(next) => setAnimationScale(next)}
        min={0}
        max={2}
        step={0.1}
      />
      <Text style={{ color: "#737373" }}>Animation scale: {scale.toFixed(1)}x</Text>
    </Column>
  );
}`,
    preview: `<div class="pv-col" style="max-width:280px">
  <span class="pv-choice"><span class="pv-switch on"></span>Reduce motion</span>
  <div class="pv-slider" style="width:100%"><div class="pv-track"><i style="width:25%"></i><b style="left:25%"></b></div></div>
  <span style="font-family:var(--font-sans);font-size:.78rem;color:#737373">Animation scale: 0.5x</span>
</div>`,
    notes: [
      "Host defaults come from the environment on Bun (<code>HOLLOW_REDUCED_MOTION=1</code>, <code>HOLLOW_ANIMATION_SCALE=0.5</code>) or from the <code>reducedMotion</code> / <code>animationScale</code> properties on the QuickJS bridge. Calls to <code>setReducedMotion</code>/<code>setAnimationScale</code> override them; <code>configureMotionPreferences</code> sets new defaults.",
      "With reduced motion, <code>&lt;Motion&gt;</code>, CSS transitions, <code>useAnimatedValue</code> and gestures snap to their targets and spiral/transition CSS is zeroed; the docs mockups above are static approximations and do not animate either.",
      "The CSS cache key includes the reduced-motion flag, so stylesheet <code>prefers-reduced-motion</code> blocks re-apply immediately when it changes.",
    ],
  },

  /* ------------------------------------------------------------------ */
  /* Utilities & theming                                                 */
  /* ------------------------------------------------------------------ */
  {
    id: "hooks",
    name: "Core hooks, context & portals",
    kind: "hook",
    category: "utilities",
    summary: "React-compatible hooks implemented by the Hollow runtime, plus context, portals, memo and refs.",
    imports: ["useState", "useEffect", "useRef", "useMemo", "useCallback", "useReducer", "useId", "useContext", "useImperativeHandle", "forwardRef", "memo", "createContext", "batchUpdates", "createPortal", "createPortalRoot"],
    props: [
      { name: "useState(initial)", type: "[T, setter]", default: "-", description: "State with a value or updater setter. Setting state schedules a render." },
      { name: "useEffect(create, deps?)", type: "void", default: "-", description: "Runs after commit; create may return a cleanup. Cleanups run on unmount, dependency change and before the next run." },
      { name: "useRef(initial) / useMemo(fn, deps) / useCallback(fn, deps)", type: "-", default: "-", description: "Stable mutable box and memoized values/callbacks." },
      { name: "useReducer(reducer, initial) / useId()", type: "-", default: "-", description: "Reducer state and stable unique ids for accessible markup." },
      { name: "createContext(default) / useContext(ctx)", type: "-", default: "-", description: "Provider/consumer state sharing without prop drilling." },
      { name: "forwardRef(Component) / useImperativeHandle(ref, create, deps?)", type: "-", default: "-", description: "Expose imperative handles to host nodes." },
      { name: "memo(Component, compare?)", type: "Component", default: "-", description: "Skips re-rendering when props are shallow-equal and state did not change." },
      { name: "createPortal(children, containerId) / createPortalRoot(id, options?)", type: "-", default: "-", description: "Render children outside the normal tree (for overlays)." },
      { name: "batchUpdates(fn)", type: "void", default: "-", description: "Groups several state updates into one render." },
    ],
    example: `function Counter() {
  const [count, setCount] = useState(0);
  const doubled = useMemo(() => count * 2, [count]);

  useEffect(() => {
    console.log("count is now", count);
    return () => console.log("cleaning up", count);
  }, [count]);

  return (
    <Row gap={10} style={{ alignItems: "center" }}>
      <Button size="sm" variant="outline" onClick={() => setCount((n) => n - 1)}>-</Button>
      <Text style={{ fontWeight: 600, minWidth: 24, textAlign: "center" }}>{count}</Text>
      <Button size="sm" onClick={() => setCount((n) => n + 1)}>+</Button>
      <Text style={{ color: "#737373" }}>doubled: {doubled}</Text>
    </Row>
  );
}`,
    preview: `<div style="display:flex;align-items:center;gap:10px;font-family:var(--font-sans)">
  <span class="pv-btn outline sm">-</span>
  <span style="font-weight:650;font-size:.9rem;color:#0a0a0a;min-width:22px;text-align:center">3</span>
  <span class="pv-btn default sm">+</span>
  <span style="font-size:.8rem;color:#737373">doubled: 6</span>
</div>`,
    notes: [
      "Effect cleanups are guaranteed to run: unmounting or replacing a subtree queues them, and a failed render discards pending effects without moving the baseline.",
      "Call <code>setState</code> from handlers, timers and effects. Outside render, updates schedule a render automatically.",
      "<code>useStoredState</code>, <code>useSetting</code>, <code>useForm</code>, <code>useTheme</code>, <code>useRouter</code> and the media/motion hooks are built on these primitives.",
    ],
  },
  {
    id: "theme",
    name: "ThemeProvider, useTheme",
    kind: "component",
    category: "utilities",
    summary: "Design tokens (colours and radii) consumed by every built-in component. Override a few tokens and the whole component library restyles; tokens are also exposed as CSS custom properties.",
    imports: ["ThemeProvider", "useTheme", "ThemeContext", "lightTheme", "darkTheme", "defaultTheme", "mergeTheme", "themeCssVariables"],
    props: [
      { name: "ThemeProvider: theme", type: "ThemeInput", default: "-", description: "Partial, nested overrides, e.g. { colors: { primary: \"#4f46e5\" }, radius: { md: 10 } }." },
      { name: "ThemeProvider: children", type: "HollowChild", default: "-", description: "Subtree that reads the merged theme." },
      { name: "useTheme()", type: "HollowTheme", default: "-", description: "{ colors, radius } from the nearest provider, or defaultTheme (light)." },
      { name: "lightTheme / darkTheme", type: "HollowTheme", default: "-", description: "Two complete token sets (neutral light palette and its dark counterpart)." },
      { name: "mergeTheme(base, ...overrides)", type: "HollowTheme", default: "-", description: "Builds a full theme from partial inputs." },
      { name: "themeCssVariables(theme)", type: "Record<string, string>", default: "-", description: "Maps tokens to --<kebab> CSS variables (chart1 to --chart-1, radius md to --radius-md)." },
      { name: "tokens", type: "string", default: "-", description: "Colours: background, foreground, card, cardForeground, popover, popoverForeground, primary, primaryForeground, secondary, secondaryForeground, muted, mutedForeground, accent, accentForeground, destructive, destructiveForeground, border, input, ring, overlay, sidebar, sidebarForeground, sidebarPrimary, sidebarPrimaryForeground, sidebarAccent, sidebarAccentForeground, sidebarBorder, sidebarRing, chart1..chart5. Radii: sm 6, md 8, lg 10, xl 14, full 999." },
    ],
    example: `const brand = mergeTheme(lightTheme, {
  colors: { primary: "#4f46e5", primaryForeground: "#ffffff", ring: "#818cf8" },
  radius: { md: 10, lg: 12 },
});

<ThemeProvider theme={brand}>
  <Column gap={10} style={{ padding: 16 }}>
    <Card>
      <CardTitle>Indigo theme</CardTitle>
      <CardDescription>Every component reads the same tokens.</CardDescription>
      <Button>Primary action</Button>
    </Card>
  </Column>
</ThemeProvider>`,
    preview: `<div class="pv-row"><div style="display:flex;flex-wrap:wrap;gap:8px;width:100%;max-width:330px">
  <span style="flex:1;min-width:64px"><span style="display:block;height:30px;border-radius:8px;background:#171717"></span><span style="font-family:var(--font-mono);font-size:.64rem;color:#737373">primary</span></span>
  <span style="flex:1;min-width:64px"><span style="display:block;height:30px;border-radius:8px;background:#4f46e5"></span><span style="font-family:var(--font-mono);font-size:.64rem;color:#737373">override</span></span>
  <span style="flex:1;min-width:64px"><span style="display:block;height:30px;border-radius:8px;background:#f5f5f5;border:1px solid #e5e5e5"></span><span style="font-family:var(--font-mono);font-size:.64rem;color:#737373">muted</span></span>
  <span style="flex:1;min-width:64px"><span style="display:block;height:30px;border-radius:8px;background:#e7000b"></span><span style="font-family:var(--font-mono);font-size:.64rem;color:#737373">destructive</span></span>
  <span style="flex:1;min-width:64px"><span style="display:block;height:30px;border-radius:8px;background:#e5e5e5"></span><span style="font-family:var(--font-mono);font-size:.64rem;color:#737373">border</span></span>
</div></div>`,
    notes: [
      "Tokens are hex strings because native paint is RGB; components resolve them with <code>useTheme()</code>, so overriding one provider restyles everything inside it.",
      "<code>ThemeProvider</code> wraps children in a <code>display: contents</code> box that defines the CSS variables, and stylesheets can use <code>var(--primary)</code> and friends.",
      "Full token palettes for both themes are listed in the <a href=\"guides.html#theme\">theme guide</a>.",
    ],
  },
  {
    id: "storage",
    name: "Storage & settings",
    kind: "hook",
    category: "utilities",
    summary: "Persistent JSON key-value storage (per-app files on Bun, in-memory elsewhere) with reactive hooks and typed settings groups with defaults and validation.",
    imports: ["useStoredState", "useSetting", "createSettings", "createStorage", "getStorage", "storage", "createMemoryStorageBackend"],
    props: [
      { name: "useStoredState(key, defaultValue, options?)", type: "[T, setter]", default: "-", description: "Reactive stored value. Setter accepts a value or updater and returns whether the write persisted. Options: storage?, validate?, parse?." },
      { name: "createSettings(schema, options?)", type: "HollowSettings", default: "-", description: "Typed group over a namespace (options.namespace, options.prefix). Schema entries: { default, validate?, parse? }." },
      { name: "settings.get / set / reset / resetAll / values / subscribe / storageKey", type: "-", default: "-", description: "Read, write (returns persisted boolean), remove one or all keys, snapshot, listen for changes." },
      { name: "useSetting(settings, key)", type: "[T, setter]", default: "-", description: "Reactive single setting backed by useStoredState." },
      { name: "createStorage({ namespace?, backend? }) / getStorage(namespace?)", type: "HollowStorage", default: "namespace \"settings\"", description: "get, set, remove, clear, has, keys, all, subscribe, plus backend/persistent/location info." },
      { name: "storage", type: "HollowStorage", default: "-", description: "Shared facade for the default namespace." },
      { name: "createMemoryStorageBackend(initial?)", type: "MemoryStorageBackend", default: "-", description: "In-memory backend for tests or isolated state (snapshot() reads its contents)." },
    ],
    example: `const settings = createSettings({
  compact: { default: false, validate: (v): v is boolean => typeof v === "boolean" },
  targetDate: { default: "2026-12-31" },
});

function Prefs() {
  const [compact, setCompact] = useSetting(settings, "compact");
  return (
    <Switch checked={compact} onChange={setCompact}>
      Compact layout {storage.persistent ? "(saved to disk)" : "(this session only)"}
    </Switch>
  );
}`,
    preview: `<div class="pv-card" style="max-width:300px">
  <div class="pv-card-row"><div class="pv-card-title">Preferences</div><span class="pv-badge secondary">Saved to disk</span></div>
  <div class="pv-card-desc" style="font-family:var(--font-mono);font-size:.72rem">{ "compact": true, "targetDate": "2026-12-31" }</div>
</div>`,
    notes: [
      "Documents are stored as <code>{ \"version\": 1, \"values\": { ... } }</code> in URL-encoded namespace files under the app's data folder (<code>%APPDATA%\\Hollow\\&lt;App&gt;</code>, <code>~/Library/Application Support/Hollow/&lt;App&gt;</code>, <code>~/.config/hollow/&lt;App&gt;</code>). Override the folder with <code>HOLLOW_STORAGE_DIR</code>.",
      "Writes use a temp file plus rename; failures keep the in-memory change, report a storage diagnostic and return <code>false</code>. Corrupt or wrong-version documents load empty and heal on the next write.",
      "Hosts without a storage backend (Android/QuickJS, tests) share an in-memory fallback per namespace and report <code>persistent: false</code>.",
      "Values must be JSON-serializable; <code>set</code> throws a TypeError otherwise. Setting <code>undefined</code> removes the key.",
    ],
  },
  {
    id: "platform",
    name: "Platform dialogs, notifications & tray",
    kind: "function",
    category: "utilities",
    summary: "Native-feeling desktop integrations: open/save file and folder dialogs and system notifications on Windows and Linux (GTK 3 + D-Bus), plus a Windows-only system tray icon.",
    imports: ["openFileDialog", "saveFileDialog", "serializeFileDialogFilters", "showNotification", "showTrayIcon", "hideTrayIcon", "onTrayEvent"],
    props: [
      { name: "openFileDialog(options?)", type: "Promise<string | null>", default: "-", description: "opens { title?, filters?: { name, extensions[] }[] }. Resolves with the chosen path or null." },
      { name: "saveFileDialog(options?)", type: "Promise<string | null>", default: "-", description: "Same options plus defaultName. Resolves with the target path or null." },
      { name: "serializeFileDialogFilters(filters)", type: "string", default: "-", description: "Converts filters to the Label|*.ext;*.ext|... form if you need to pass them through." },
      { name: "showNotification(title, body?)", type: "Promise<boolean>", default: "-", description: "Shows a system notification (Windows balloon/toast or Linux D-Bus notification)." },
      { name: "showTrayIcon(options?)", type: "Promise<boolean>", default: "-", description: "{ tooltip?, icon? } shows a tray icon; hideTrayIcon() removes it." },
      { name: "onTrayEvent(listener)", type: "() => void", default: "-", description: "Subscribes to click, right-click, double-click and notification-click; returns an unsubscribe." },
    ],
    example: `async function exportReport() {
  const target = await saveFileDialog({
    title: "Export report",
    defaultName: "report.csv",
    filters: [{ name: "CSV files", extensions: ["csv"] }],
  });
  if (!target) return;
  await writeReport(target);
  await showNotification("Export complete", target);
}

useEffect(() => {
  showTrayIcon({ tooltip: "Hollow Tasks" });
  const off = onTrayEvent((event) => {
    if (event === "click") focusMainWindow();
  });
  return () => {
    off();
    hideTrayIcon();
  };
}, []);`,
    preview: `<div style="display:flex;flex-direction:column;gap:8px;width:100%;max-width:310px;font-family:var(--font-sans);font-size:.8rem">
  <div style="border:1px solid #e5e5e5;border-radius:10px;background:#fff;padding:10px 12px;display:flex;align-items:center;gap:10px;box-shadow:0 10px 22px -16px rgba(0,0,0,.35)">
    <span style="width:26px;height:26px;border-radius:8px;background:#171717;color:#fafafa;display:grid;place-items:center;font-size:.66rem;font-weight:700;flex:none">H</span>
    <div style="flex:1;min-width:0"><div style="font-weight:650;color:#0a0a0a">Export complete</div><div style="color:#737373;font-size:.72rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">C:\\Users\\you\\Documents\\report.csv</div></div>
  </div>
  <div class="pv-row"><span class="pv-btn outline sm">Open file</span><span class="pv-btn outline sm">Save file</span><span class="pv-badge outline">Tray icon on</span></div>
</div>`,
    notes: [
      "Windows and Linux implement the dialogs and notifications. Linux uses native GTK 3 file chooser windows (built when <code>pkg-config gtk+-3.0</code> is available) and calls the freedesktop.org notification service on the D-Bus session bus; without GTK 3, Linux dialogs report unavailable and notifications resolve <code>false</code>.",
      "The system tray is Windows-only: on other hosts, including Linux and Android, <code>showTrayIcon</code> resolves <code>false</code>, <code>hideTrayIcon</code> is a no-op and <code>onTrayEvent</code> never fires. Dialogs throw on unsupported hosts (Android, unknown), so guard with <code>getHollowHost().platform</code> or ignore the return values.",
      "Tray events arrive through a window message and are drained each tick by the runtime, so your listener runs on the main flow.",
    "Windows 11 places new tray icons in the hidden-icons overflow (<code>^</code> next to the clock) by default; pin the app under Taskbar settings to keep it on the visible taskbar.",
    ],
  },
  {
    id: "clipboard",
    name: "Clipboard helpers",
    kind: "function",
    category: "utilities",
    summary: "Promise-based text read/write through the host's native clipboard implementation.",
    imports: ["readClipboardText", "writeClipboardText"],
    props: [
      { name: "writeClipboardText(text)", type: "Promise<boolean>", default: "-", description: "Copies text; resolves true when the host accepted it." },
      { name: "readClipboardText()", type: "Promise<string | null>", default: "-", description: "Reads text, or null when unavailable." },
    ],
    example: `async function copyInvite() {
  const ok = await writeClipboardText(inviteLink);
  setCopied(ok);
}

<Button variant="outline" size="sm" onClick={copyInvite}>
  {copied ? "Copied" : "Copy invite link"}
</Button>`,
    preview: `<div class="pv-row"><span class="pv-btn outline sm">Copy invite link</span><span class="pv-badge" style="background:#ecfdf5;color:#047857;border-color:#a7f3d0">Copied</span></div>`,
    notes: [
      "On Linux the clipboard is served from a hidden X11 window for as long as the app is polling events; on Windows the native clipboard is used directly.",
    ],
  },
  {
    id: "responsive",
    name: "Responsive hooks & media queries",
    kind: "hook",
    category: "utilities",
    summary: "Viewport size tracking and CSS media-query evaluation that mirror the native CSS engine's media-query support, so JS and stylesheets agree on breakpoints.",
    imports: ["useViewport", "useMediaQuery", "useBreakpoint", "BREAKPOINTS", "breakpoint", "mediaUp", "mediaDown", "getResponsiveViewport", "subscribeViewport", "matchMediaQuery"],
    props: [
      { name: "useViewport()", type: "{ width, height }", default: "-", description: "Reactive viewport size updated before each render." },
      { name: "useMediaQuery(query)", type: "boolean", default: "-", description: "Evaluates a media query string against the viewport and motion preferences." },
      { name: "useBreakpoint()", type: "\"xs\" | \"sm\" | \"md\" | \"lg\" | \"xl\" | \"2xl\"", default: "-", description: "Current named breakpoint." },
      { name: "BREAKPOINTS", type: "{ sm: 640, md: 768, lg: 1024, xl: 1280, ... }", default: "-", description: "Pixel thresholds (import to read exact values)." },
      { name: "breakpoint(name) / mediaUp(name) / mediaDown(name)", type: "number / string", default: "-", description: "Build min-width / max-width query strings, e.g. mediaUp(\"md\") = \"(min-width: 768px)\"." },
      { name: "getResponsiveViewport() / subscribeViewport(fn) / matchMediaQuery(query, viewport?)", type: "-", default: "-", description: "Non-reactive viewport access, change subscription and pure query matcher." },
    ],
    example: `const width = useViewport().width;
const wide = useMediaQuery(mediaUp("lg"));
const size = useBreakpoint();

<Column gap={6} style={{ padding: wide ? 24 : 12 }}>
  <Text style={{ fontWeight: 600 }}>Breakpoint: {size}</Text>
  <Text style={{ color: "#737373" }}>{width}px wide</Text>
</Column>`,
    preview: `<div style="display:flex;align-items:flex-end;gap:12px;font-family:var(--font-mono);font-size:.64rem;color:#737373">
  <div style="text-align:center"><div style="width:34px;height:60px;border:2px solid #c7d2fe;border-radius:8px;background:#eef2ff"></div>xs</div>
  <div style="text-align:center"><div style="width:56px;height:60px;border:2px solid #a5b4fc;border-radius:8px;background:#e0e7ff"></div>sm</div>
  <div style="text-align:center"><div style="width:86px;height:60px;border:2px solid #818cf8;border-radius:8px;background:#c7d2fe"></div>md</div>
  <div style="text-align:center"><div style="width:124px;height:60px;border:2px solid #4f46e5;border-radius:8px;background:linear-gradient(135deg,#c7d2fe,#818cf8)"></div>lg+</div>
</div>`,
    notes: [
      "The CSS engine re-parses <code>@media</code> blocks whenever the viewport changes, so stylesheet breakpoints and these hooks update together.",
      "Media queries support min-/max-width/height in px, em, rem, vw and vh, range syntax, orientation, aspect-ratio, media types and not/only/and/comma lists. <code>prefers-color-scheme</code> always evaluates false; <code>prefers-reduced-motion</code> reads the motion preference.",
    ],
  },
  {
    id: "devtools",
    name: "Inspector & developer tools",
    kind: "module",
    category: "utilities",
    summary: "Built-in debugging: an F12 component/layout inspector overlay, an F3 debug HUD, structured diagnostics and frame/component statistics. Pure TypeScript — no native calls.",
    imports: ["buildInspectorSnapshot", "inspectTree", "formatInspectorTree", "findInspectorNodeAt", "createInspectorController", "INSPECTOR_TOGGLE_KEY", "reportDiagnostic", "getDiagnostics", "clearDiagnostics", "formatDiagnostics", "getDevToolsStats", "resetDevTools", "formatDevToolsReport", "createDebugOverlayController", "DEVTOOLS_TOGGLE_KEY"],
    props: [
      { name: "inspector option: WindowOptions.inspector", type: "boolean", default: "on in dev mode", description: "Enables the F12 inspector overlay for the window." },
      { name: "buildInspectorSnapshot() / inspectTree()", type: "InspectorSnapshot / InspectorNode[]", default: "-", description: "Component and host node tree with props, hook state, window rect, document rect, overlay, zIndex, clipping and visibility." },
      { name: "findInspectorNodeAt(x, y)", type: "InspectorNode | null", default: "-", description: "Hit-tests the inspector tree, respecting scroll, clipping, hidden nodes and overlays." },
      { name: "formatInspectorTree(roots?) / describeInspectorNode(node)", type: "string", default: "-", description: "Human-readable tree dump and node summary." },
      { name: "createInspectorController(options?)", type: "InspectorController", default: "-", description: "Programmatic controller behind the F12 overlay (toggle, pointer handling, pinned node)." },
      { name: "reportDiagnostic(level, source, message)", type: "void", default: "-", description: "Adds a deduplicated diagnostic (info/warn/error) to the ring buffer (max 100)." },
      { name: "getDiagnostics() / clearDiagnostics() / formatDiagnostics()", type: "-", default: "-", description: "Read, clear and format collected diagnostics." },
      { name: "getDevToolsStats() / formatDevToolsReport() / resetDevTools()", type: "-", default: "-", description: "Frame timings, paint command counts, host node counts and component render counts (last/average/max)." },
      { name: "createDebugOverlayController(options?)", type: "DebugOverlayController", default: "-", description: "Non-modal bottom-left HUD; F3 (DEVTOOLS_TOGGLE_KEY) toggles it. WindowOptions.devtools enables it." },
    ],
    example: `// In dev mode the inspector (F12) and the HUD (F3) are enabled automatically.
// Add your own diagnostics and read stats in code:
reportDiagnostic("warn", "sync", "Retrying in 2s");
console.log(formatDiagnostics());

const stats = getDevToolsStats();
console.log("last frame", stats.last.totalMs.toFixed(2), "ms");
console.log(formatDevToolsReport());`,
    preview: `<div style="display:flex;gap:10px;flex-wrap:wrap;align-items:flex-start;width:100%;max-width:330px;font-family:var(--font-sans)">
  <div style="border:1px solid #10b981;border-radius:9px;background:#ecfdf5;padding:8px 10px;font-size:.72rem;color:#065f46;min-width:140px">
    <div style="font-weight:700;margin-bottom:4px">Selected node</div>
    <div style="font-family:var(--font-mono);font-size:.66rem;line-height:1.6">&lt;Button id="save"&gt;<br>rect 320 x 36<br>component: Toolbar &gt; Button</div>
  </div>
  <div style="border:1px solid #e5e5e5;border-radius:9px;background:#0f1118;color:#e5e7eb;padding:8px 10px;font-family:var(--font-mono);font-size:.68rem;line-height:1.65;min-width:128px">
    <div><b>F3</b> Debug HUD</div>
    <div>render 0.8 ms</div>
    <div>layout 0.4 ms</div>
    <div>paint 1.1 ms (42 cmds)</div>
    <div>nodes 118</div>
  </div>
</div>`,
    notes: [
      "F12 is modal: hover highlights blue, click pins amber and opens the details panel, Esc closes, and keys/mouse are swallowed while it is open. F3 is non-modal and only consumes F3.",
      "Diagnostics are deduplicated with a count. The runtime reports duplicate sibling keys, invalid paint text, caught error-boundary errors and uncaught render errors; app code can add its own.",
    ],
  },
];