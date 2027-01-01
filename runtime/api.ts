export { createWindow, createWindow as createApp, openWindow, launchApp } from "./hollow";
export type { WindowOptions, HollowWindow } from "./hollow";
export { pickNativeFolder } from "./native";
export {
  openFileDialog,
  saveFileDialog,
  pickFolderDialog,
  serializeFileDialogFilters,
  showNotification,
  showTrayIcon,
  hideTrayIcon,
  onTrayEvent,
  setSoftKeyboard,
  syncSoftKeyboard,
} from "./platform";
export type {
  FileDialogFilter,
  OpenFileDialogOptions,
  SaveFileDialogOptions,
  TrayEvent,
  TrayEventListener,
  TrayIconOptions,
} from "./platform";

export { Fragment, jsx, jsxs, jsxDEV, createContext } from "./jsx-runtime";
export type { HollowContext } from "./jsx-runtime";
export type { HollowChild, HollowElement } from "./jsx-runtime";
export { createPortal, createPortalRoot, createModalRoot } from "./portal";
export type { PortalRoot } from "./portal";

export {
  useState, useEffect, useRef, useMemo, useCallback, useReducer, useId, useContext, useImperativeHandle,
} from "./hooks";
export { batchUpdates } from "./hooks";
export type { MutableRefObject } from "./hooks";

export { forwardRef, assignRef } from "./refs";
export type {
  Ref,
  RefCallback,
  RefObject,
  HollowRect,
  HollowNodeHandle,
  ForwardRefComponent,
  ForwardRefRenderFunction,
} from "./refs";

// Theme: the default (light) shadcn-style token set every built-in component reads.
export { ThemeProvider, ThemeContext, useTheme, lightTheme, darkTheme, defaultTheme, mergeTheme, themeCssVariables } from "./styling/theme";
export type { HollowTheme, ThemeColors, ThemeRadius, ThemeInput } from "./styling/theme";

// Responsive layout: CSS media queries + viewport hooks
// (viewport store is updated by the window render loop before each render).
export {
  BREAKPOINTS,
  breakpoint,
  mediaUp,
  mediaDown,
  getResponsiveViewport,
  subscribeViewport,
  matchMediaQuery,
  useViewport,
  useMediaQuery,
  useBreakpoint,
  useMotionPreferences,
  useReducedMotion,
  useAnimationScale,
} from "./responsive";
export type { ViewportSize, BreakpointName, MotionPreferences } from "./responsive";

// Paint-stage motion engine (opacity/transform/FLIP offsets keyed by node path)
// and the reduced-motion / animation-scale preferences.
export {
  setMotionFrameScheduler,
  getMotionValues,
  getActiveMotionCount,
  setMotionValues,
  snapMotionValues,
  cancelMotion,
  clearMotionValues,
  animateMotion,
  animateMotionFrom,
  tickMotion,
  resetMotion,
  motionNow,
  isDefaultMotionTarget,
  restingMotionTarget,
  registerLayoutMotion,
  applyLayoutMotion,
  layoutTransition,
  rewriteReducedMotionCss,
  configureMotionPreferences,
  getReducedMotion,
  getAnimationScale,
  getMotionTimeScale,
  setReducedMotion,
  setAnimationScale,
  subscribeMotionPreferences,
  matchMotionPreference,
} from "./motion";
export type {
  MotionProp,
  MotionValues,
  MotionTarget,
  MotionEasing,
  MotionTransition,
  MotionHandle,
  MotionRect,
} from "./motion";

// CSS transition parsing/engine helpers (used by applyNativeCss and tests)
export {
  parseTransition,
  parseTransitionStyle,
  parseTransitionTiming,
  parseTransitionTime,
  styleKeyToCssProperty,
} from "./transitions";
export type { TransitionSpec, TransitionTiming } from "./transitions";

// box-shadow parsing helpers
export { parseBoxShadow, parseCssColor, colorToArgb, colorToHex8 } from "./shadow";
export type { BoxShadow, RgbaColor } from "./shadow";

// Text wrapping (white-space) used by layout; exported for measuring/truncation
export { wrapText } from "./layout";
export type { TextWhiteSpace } from "./layout";

// Primitives
export {
  Button, buttonVariants, Badge, badgeVariants, Card, CardHeader, CardTitle, CardDescription,
  CardAction, CardContent, CardFooter, Alert, AlertTitle, AlertDescription, Avatar, Skeleton,
  Separator, Kbd, Spinner, Label, Input, Textarea, CheckMark,
} from "./components/primitives";
export type {
  BaseProps, ButtonVariant, ButtonSize, ButtonProps, BadgeVariant, BadgeProps, CardProps,
  AlertProps, AvatarProps, LabelProps, InputProps, TextareaProps,
} from "./components/primitives";

// Form controls
export { Checkbox, Switch, RadioGroup, Select, Slider, Progress, Toggle } from "./components/forms";
export type {
  CheckboxProps, SwitchProps, RadioOption, RadioGroupProps, SelectOption, SelectProps,
  SliderProps, ProgressProps, ToggleProps,
} from "./components/forms";

// Forms: headless state + validation (useForm) and semantic fields (Form, FormField, ...)
export { useForm, isEmptyFieldValue, validateFieldValue, validateFormValues } from "./form";
export type {
  FormValues, FieldName, FormErrors, FormTouched, ValidateOn, FieldValidator, NumericRule, PatternRule,
  FieldRules, FormRules, FormValidator, FormSubmitHelpers, FormSubmitHandler, FormConfig,
  SetValueOptions, FormFieldBinding, FormApi,
} from "./form";
export { Form } from "./components/form";
export { FormField, FormLabel, FormDescription, FormMessage } from "./components/form";
export type {
  FormProps, FormFieldProps, FormLabelProps, FormDescriptionProps, FormMessageProps,
} from "./components/form";
export { useFormContext, useFormField, useFormControl, FormContext, FormFieldContext } from "./form-context";
export type {
  FormFieldContextValue, FormControlSemanticProps, ResolvedFormControl,
} from "./form-context";

// Overlays (dialogs, popovers, menus)
export { Dialog, AlertDialog, Popover, Tooltip } from "./components/overlays";
export type {
  DialogProps, AlertDialogProps, PopoverProps, PopoverTriggerState, TooltipProps,
} from "./components/overlays";
export { DropdownMenu, ContextMenu, Menubar } from "./components/menus";
export type {
  MenuItem, MenuItemKind, DropdownMenuItem, DropdownMenuProps, ContextMenuProps,
  MenubarMenu, MenubarProps,
} from "./components/menus";

// Navigation
export { Tabs, TabsList, TabsTrigger, TabsContent, Accordion, Breadcrumb } from "./components/navigation";
export type {
  TabsProps, TabsTriggerProps, AccordionItem, AccordionProps, BreadcrumbItem, BreadcrumbProps,
} from "./components/navigation";
export { Router, RouterLink, useRouter, useRoute, useParams } from "./components/router";
export type {
  RouterProps, RouterApi, RouterLinkProps, RouterNavigateOptions, RouteComponent, RouteComponentProps,
  RouteHistorySnapshot, RouteLocation, RouteParams,
} from "./components/router";

// Data display
export {
  Table, TableHeader, TableBody, TableFooter, TableRow, TableHead, TableCell, TableCaption, DataTable, DataGrid,
} from "./components/table";
export type {
  TableProps, TableRowProps, TableCellProps, TableAlign, DataTableProps, DataTableColumn,
  DataTableKey, DataTableKeyList, DataTableSelectionMode,
} from "./components/table";

// Calendar and pickers
export { Calendar, DatePicker, formatPickerDate } from "./components/calendar";
export type { CalendarProps, DatePickerProps } from "./components/calendar";
export { DateTimePicker } from "./components/DateTimePicker";
export type { DateTimePickerProps } from "./components/DateTimePicker";

// Core inputs and layout helpers
export { TextInput } from "./components/TextInput";
export type { TextInputProps, TextInputHandle } from "./components/TextInput";
export { TextArea } from "./components/TextArea";
export { readClipboardText, writeClipboardText } from "./clipboard";
export type { TextAreaProps, TextAreaHandle } from "./components/TextArea";
export { Divider } from "./components/Divider";
export { SplitPane } from "./components/split-pane";
export type { SplitPaneProps, SplitDirection } from "./components/split-pane";
export { ErrorBoundary } from "./components/ErrorBoundary";
export type { ErrorBoundaryProps, ErrorBoundaryFallback } from "./components/ErrorBoundary";
export { Suspense } from "./components/Suspense";
export type { SuspenseProps } from "./components/Suspense";
export { ScrollView, VirtualizedList } from "./components/ScrollView";
export type { ScrollViewProps, ScrollHandle, VirtualizedListProps } from "./components/ScrollView";
export { Column, Row, Text } from "./components/layout";
export type { LayoutProps } from "./components/layout";
export { Image } from "./components/Image";
export type { ImageProps, ImageResizeMode } from "./components/Image";
export {
  getImageState, getImageInfo, invalidateImage, clearImageCache, subscribeImages,
} from "./images";
export type { ImageState, ImageStatus } from "./images";
export type { ImageInfo } from "./image-info";
export { rasterizeSvg, isSvgBytes, encodePng } from "./svg";
export type { SvgRasterResult } from "./svg";
export { registerFont, registerFonts, setDefaultFontFamily } from "./fonts";
export type { FontRegistration } from "./fonts";
export { Motion } from "./components/motion";
export type { MotionProps, MotionPhase, MotionTransitionGroup } from "./components/motion";

// Gesture-driven paint-stage animations (drag, pan, pinch) and spring helpers
export { useDrag, usePan, usePinch, spring, springEasing } from "./gestures";
export type {
  DragOptions, PanOptions, DragHandlers, PanHandlers, DragApi, PanApi,
  GestureAxis, GesturePoint, PinchOptions, PinchApi, SpringOptions,
} from "./gestures";

// Window fullscreen state (native switch + <Video> fullscreen surface)
export {
  useFullscreen,
  setFullscreen,
  toggleFullscreen,
  isFullscreen,
  isFullscreenSupported,
  getFullscreenOwner,
} from "./fullscreen";
export type { FullscreenApi } from "./fullscreen";

// Audio and video playback (native Media Foundation on Windows, GStreamer on Linux, FFmpeg fallback elsewhere)
export { Audio, Video, DEFAULT_VIDEO_CONTROL_COLORS } from "./components/media";
export type {
  AudioProps, VideoProps, MediaPlaybackProps,
  VideoControlIds, VideoControlColors, VideoControlsApi,
} from "./components/media";
export {
  useMediaPlayer,
  clampMediaVolume,
  clampMediaTime,
  formatMediaTime,
  createInitialMediaStatus,
  createUnsupportedMediaPlayer,
  openMediaPlayer,
  MEDIA_UNSUPPORTED_MESSAGE,
} from "./media";
export type {
  HollowMediaPlayer,
  MediaKind,
  MediaPlaybackState,
  MediaStatus,
  MediaPlayerOptions,
  MediaPlayerCallbacks,
  UseMediaPlayerOptions,
  MediaPlayerApi,
} from "./media";

export { memo, shallowEqual } from "./memo";
export type { MemoConfig } from "./memo";

// Component and layout inspector (overlay in dev windows + programmatic tree API)
export {
  INSPECTOR_TOGGLE_KEY,
  INSPECTOR_CLOSE_KEY,
  buildInspectorSnapshot,
  inspectTree,
  findInspectorNodeAt,
  describeInspectorNode,
  describeInspectorDetails,
  formatInspectorValue,
  formatInspectorTree,
  createInspectorController,
  setInspectorRenderTree,
  getInspectorRenderTree,
} from "./inspector";
export type {
  InspectorNode,
  InspectorSnapshot,
  InspectorState,
  InspectorHook,
  InspectorNodeKind,
  InspectorController,
  InspectorControllerOptions,
  BuildInspectorOptions,
} from "./inspector";

// Developer debugging tools: diagnostics, frame/component stats, F3 debug HUD
export {
  DEVTOOLS_TOGGLE_KEY,
  MAX_DIAGNOSTICS,
  reportDiagnostic,
  getDiagnostics,
  clearDiagnostics,
  formatDiagnostics,
  getDevToolsStats,
  resetDevTools,
  getComponentRenderCounts,
  formatDevToolsReport,
  describeDevToolsLines,
  createDebugOverlayController,
} from "./devtools";
export type {
  DiagnosticLevel,
  DiagnosticEntry,
  FrameTimings,
  ComponentRenderCount,
  DevToolsAverages,
  DevToolsStats,
  DebugOverlayController,
} from "./devtools";

export { useAnimatedValue, Easing, mixColor, lerp } from "./animation";
export type { AnimationOptions } from "./animation";

// Persistent settings/storage (per-app JSON files on Bun; in-memory where no backend exists)
export {
  createStorage,
  getStorage,
  storage,
  createMemoryStorageBackend,
  useStoredState,
  createSettings,
  useSetting,
  STORAGE_FORMAT_VERSION,
  DEFAULT_STORAGE_NAMESPACE,
} from "./storage";
export type {
  HollowStorage,
  StorageOptions,
  StorageChangeListener,
  MemoryStorageBackend,
  StoredStateOptions,
  StoredStateSetter,
  SettingDefinition,
  SettingsSchema,
  SettingsKey,
  SettingsValue,
  SettingsValues,
  SettingsOptions,
  SettingsChangeListener,
  HollowSettings,
} from "./storage";

export {
  ERROR_OVERLAY_TITLE,
  ERROR_OVERLAY_HINT,
  describeError,
  wrapOverlayLines,
  createErrorOverlayCommands,
} from "./error-overlay";
export type { ErrorDetails } from "./error-overlay";

export {
  STACK_FRAME_LIMIT,
  normalizeStack,
  normalizeStackPath,
} from "./stack-trace";
export type { NormalizeStackOptions } from "./stack-trace";

export type {
  HollowKeyEvent,
  HollowTextInputEvent,
  HollowInputEvent,
} from "./keyboard";

// Multiple windows and window controls (title, bounds, center, min/max, maximize/minimize)
export {
  listWindows,
  listWindowIds,
  getWindowState,
  getActiveWindowId,
  selectWindow,
  useWindowState,
  subscribeWindowState,
  setWindowTitle,
  getWindowTitle,
  setWindowSize,
  getWindowSize,
  setWindowPosition,
  getWindowPosition,
  centerWindow,
  setMinWindowSize,
  setMaxWindowSize,
  maximizeWindow,
  unmaximizeWindow,
  minimizeWindow,
  restoreWindow,
  isWindowMaximized,
  isWindowMinimized,
  WINDOW_FLAG_FRAMELESS,
  WINDOW_FLAG_TOPMOST,
  WINDOW_FLAG_POSITIONED,
} from "./window";
export type {
  WindowState,
  WindowSize,
  WindowPosition,
  WindowBounds,
  WindowController,
} from "./window";

// App lifecycle events (focus/blur, background/foreground, quit)
export {
  onAppLifecycle,
  pollLifecycleEvents,
  dispatchLifecycleEvent,
  getAppState,
  subscribeAppState,
  useAppState,
  useAppActive,
  resetLifecycleState,
  parseLifecycleCode,
  LIFECYCLE_FOCUS,
  LIFECYCLE_BLUR,
  LIFECYCLE_BACKGROUND,
  LIFECYCLE_FOREGROUND,
  LIFECYCLE_QUIT,
  LIFECYCLE_BACK,
  onBackButton,
  useBackButton,
} from "./lifecycle";
export type {
  AppLifecycleEvent,
  AppLifecycleEventType,
  AppLifecycleState,
  AppLifecycleStateName,
  AppLifecycleListener,
} from "./lifecycle";

// Deep links and URL scheme handling
export {
  parseDeepLink,
  isDeepLinkUrl,
  findLaunchUrl,
  getLaunchUrls,
  getInitialUrl,
  consumeInitialUrl,
  onOpenUrl,
  pollUrlEvents,
  dispatchOpenUrl,
  registerUrlScheme,
  unregisterUrlScheme,
  normalizeUrlScheme,
  resetDeepLinkState,
} from "./deeplinks";
export type { ParsedDeepLink, UrlListener } from "./deeplinks";

// Drag-and-drop files and clipboard images
export {
  onFileDrop,
  pollFileDropEvents,
  enableFileDrop,
  isFileDropEnabled,
  readClipboardImage,
  writeClipboardImage,
  readNativeClipboardImage,
  clipboardImageFromRgba,
  rgbaToPng,
  resetFileDropState,
} from "./dnd";
export type { FileDropEvent, FileDropListener, ClipboardImage } from "./dnd";

// OS appearance (light/dark) queries and live change events
export {
  parseThemeCode,
  getColorScheme,
  dispatchColorSchemeChange,
  getSystemTheme,
  refreshColorScheme,
  onColorSchemeChange,
  pollAppearanceEvents,
  useColorScheme,
  resetAppearanceState,
} from "./appearance";
export type { ColorScheme } from "./appearance";

// Displays and monitors
export {
  parseMonitorList,
  listMonitors,
  getPrimaryMonitor,
  getDisplayScale,
  getDisplays,
} from "./display";
export type { MonitorInfo, DisplayInfo } from "./display";

// Filesystem (Bun + QuickJS hosts)
export {
  getPaths,
  exists,
  stat,
  readFile,
  writeFile,
  readTextFile,
  writeTextFile,
  readDir,
  mkdir,
  remove,
  rename,
} from "./fs";
export type { DirEntry, FileStat, FsPaths } from "./fs";

// Networking (Bun fetch / Android HttpURLConnection)
export { fetch, fetchJson, HttpResponse } from "./fetch";
export type { FetchOptions } from "./fetch";

// Native modules / plugins
export { loadNativeModule } from "./native-modules";
export type { NativeModule, NativeModuleOptions } from "./native-modules";

// Accessibility: configuration (text scale, high contrast, focus order/ring)
export {
  configureAccessibility,
  resetAccessibilityConfig,
  getAccessibilityConfig,
  subscribeAccessibilityConfig,
  setSystemAccessibility,
  getSystemAccessibility,
  getEffectiveTextScale,
  isHighContrast,
  getFocusConfig,
  getFocusRingOptions,
  areAnnouncementsEnabled,
  isAuditEnabled,
  DEFAULT_FOCUS_RING,
} from "./a11y-config";
export type {
  AccessibilityConfig,
  FocusConfig,
  FocusRingOptions,
  SystemAccessibilityState,
  TextScaleSetting,
  HighContrastSetting,
  FocusOrderMode,
  FocusRingStyle,
  FocusRingVisibility,
} from "./a11y-config";

// Accessibility tree, announcements, live regions, settings hooks, native bridge
export {
  ACCESSIBILITY_ROLES,
  A11Y_FLAG,
  buildAccessibilityTree,
  flattenAccessibilityTree,
  findAccessibilityNode,
  describeAccessibilityTree,
  encodeAccessibilityTree,
  serializeAccessibilityTree,
  createAccessibilitySnapshot,
  announce,
  getAnnouncements,
  clearAnnouncements,
  subscribeAnnouncements,
  useAnnouncements,
  useAnnounce,
  announceLiveRegions,
  resetLiveRegions,
  pollAccessibilitySettings,
  refreshAccessibilitySettings,
  getTextScale,
  getHighContrast,
  subscribeAccessibility,
  onAccessibilityChange,
  useTextScale,
  useHighContrast,
  useSystemAccessibility,
  setAccessibilityNative,
  getAccessibilityNative,
  resetAccessibilityRuntime,
  syncAccessibilityTree,
  getLastAccessibilityTree,
  pollAccessibilityActions,
} from "./accessibility";
export type {
  AccessibilityRole,
  AccessibilityState,
  AccessibilityBounds,
  AccessibilityNode,
  AccessibilityTree,
  BuildAccessibilityTreeOptions,
  AnnouncementPriority,
  Announcement,
  AnnounceOptions,
  AccessibilityNativeBridge,
  AccessibilityAction,
} from "./accessibility";

// Accessibility audit (component tests and dev-time per-frame audit)
export {
  auditAccessibility,
  formatAccessibilityAudit,
  reportAccessibilityAudit,
  useAccessibilityAudit,
  auditFrameIfEnabled,
} from "./a11y-audit";
export type {
  AccessibilityAuditSeverity,
  AccessibilityAuditIssue,
  AccessibilityAuditOptions,
  AccessibilityAuditResult,
} from "./a11y-audit";

// Focus management helpers (scopes, ordering, focus-visible)
export {
  focusNodeById,
  activateNodeById,
  getFocusedId,
  isFocusVisible,
  setFocusVisible,
  pushFocusScope,
  popFocusScope,
  getFocusScope,
  clearFocusScopes,
} from "./events";
