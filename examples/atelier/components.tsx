import { createContext } from "../../runtime/jsx-runtime";
import { useContext } from "../../runtime/hooks";
import type { ArtKind } from "./data";

export interface StoreTheme {
  headerTop: string;
  headerSub: string;
  bg: string;
  surface: string;
  surfaceElevated: string;
  surfaceHover: string;
  border: string;
  borderStrong: string;
  divider: string;
  ink: string;
  inkSecondary: string;
  inkMuted: string;
  teal: string;
  amazonOrange: string;
  amazonYellow: string;
  amazonYellowBorder: string;
  amazonBuyOrange: string;
  dealRed: string;
  dealRedSoft: string;
  success: string;
  successSoft: string;
  warning: string;
  warningSoft: string;
  info: string;
  infoSoft: string;
}

export const AMAZON_THEME: StoreTheme = {
  headerTop: "#131921",
  headerSub: "#232f3e",
  bg: "#e3e6e6",
  surface: "#ffffff",
  surfaceElevated: "#f7f8f8",
  surfaceHover: "#f0f2f2",
  border: "#d5d9d9",
  borderStrong: "#888c8c",
  divider: "#e7e7e7",
  ink: "#0f1111",
  inkSecondary: "#565959",
  inkMuted: "#6f7373",
  teal: "#007185",
  amazonOrange: "#febd69",
  amazonYellow: "#ffd814",
  amazonYellowBorder: "#fcd200",
  amazonBuyOrange: "#ffa41c",
  dealRed: "#cc0c39",
  dealRedSoft: "#fdf0f3",
  success: "#067d62",
  successSoft: "#eaf7f3",
  warning: "#de7921",
  warningSoft: "#fef6ed",
  info: "#007185",
  infoSoft: "#ebf5f7",
};

export const StoreThemeContext = createContext<StoreTheme>(AMAZON_THEME);
export function useTheme(): StoreTheme {
  return useContext(StoreThemeContext);
}

/**
 * Pure native vector-style product illustrations built from Hollow primitives.
 */
export function ProductArt({
  kind,
  bodyHex,
  accentHex,
  stageBg = "#f7f8f8",
  scale = 1,
}: {
  kind: ArtKind;
  bodyHex: string;
  accentHex: string;
  stageBg?: string;
  scale?: number;
}) {
  const s = (v: number) => Math.max(1, Math.round(v * scale));

  switch (kind) {
    case "keyboard":
      return (
        <box
          style={{
            width: s(156),
            height: s(70),
            borderRadius: s(10),
            background: bodyHex,
            borderWidth: 1,
            borderColor: "#485268",
            padding: s(8),
            gap: s(5),
          }}
        >
          {[0, 1, 2].map((rowIdx) => (
            <row key={rowIdx} style={{ flexDirection: "row", gap: s(3), width: s(140) }}>
              {(rowIdx === 2
                ? [14, 14, 14, 46, 14, 14, 14]
                : [15, 15, 15, 15, 15, 15, 15, 17]
              ).map((w, colIdx) => {
                const isEsc = rowIdx === 0 && colIdx === 0;
                const isEnter = rowIdx === 1 && colIdx === 7;
                return (
                  <box
                    key={colIdx}
                    style={{
                      width: s(w),
                      height: s(14),
                      borderRadius: s(3),
                      background: isEsc ? accentHex : isEnter ? "#5c6882" : "#181d28",
                      borderWidth: 1,
                      borderColor: isEsc ? accentHex : "#343e54",
                    }}
                  />
                );
              })}
            </row>
          ))}
        </box>
      );

    case "headphones":
      return (
        <column style={{ flexDirection: "column", alignItems: "center", width: s(116), height: s(96) }}>
          <box
            style={{
              width: s(86),
              height: s(44),
              borderRadius: s(40),
              borderWidth: Math.max(2, s(6)),
              borderColor: bodyHex,
              background: stageBg,
              alignItems: "center",
              justifyContent: "flex-end",
            }}
          >
            <box style={{ width: s(64), height: s(16), background: stageBg, borderRadius: s(8) }} />
          </box>
          <row
            style={{
              flexDirection: "row",
              justifyContent: "space-between",
              width: s(106),
              marginTop: s(-12),
            }}
          >
            <box
              style={{
                width: s(28),
                height: s(52),
                borderRadius: s(12),
                background: bodyHex,
                borderWidth: 1,
                borderColor: "#505a70",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <box style={{ width: s(8), height: s(22), borderRadius: s(4), background: accentHex }} />
            </box>
            <box
              style={{
                width: s(28),
                height: s(52),
                borderRadius: s(12),
                background: bodyHex,
                borderWidth: 1,
                borderColor: "#505a70",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <box style={{ width: s(8), height: s(22), borderRadius: s(4), background: accentHex }} />
            </box>
          </row>
        </column>
      );

    case "lamp":
      return (
        <column style={{ flexDirection: "column", alignItems: "center", width: s(112), height: s(96), justifyContent: "flex-end" }}>
          <box
            style={{
              width: s(82),
              height: s(12),
              borderRadius: s(6),
              background: bodyHex,
              borderWidth: 1,
              borderColor: "#525b70",
              marginLeft: s(24),
            }}
          />
          <box
            style={{
              width: s(64),
              height: s(5),
              borderRadius: s(2),
              background: accentHex,
              marginLeft: s(24),
            }}
          />
          <box style={{ width: s(7), height: s(56), background: bodyHex, marginRight: s(34) }} />
          <box
            style={{
              width: s(70),
              height: s(14),
              borderRadius: s(7),
              background: bodyHex,
              borderWidth: 1,
              borderColor: "#505a70",
              marginRight: s(22),
              justifyContent: "center",
              paddingLeft: s(10),
            }}
          >
            <box style={{ width: s(10), height: s(6), borderRadius: s(3), background: accentHex }} />
          </box>
        </column>
      );

    case "speaker":
      return (
        <box
          style={{
            width: s(74),
            height: s(96),
            borderRadius: s(16),
            background: bodyHex,
            borderWidth: 1,
            borderColor: "#505d72",
            alignItems: "center",
            justifyContent: "space-between",
            paddingY: s(12),
          }}
        >
          <box
            style={{
              width: s(24),
              height: s(24),
              borderRadius: s(12),
              background: "#151a24",
              borderWidth: 2,
              borderColor: accentHex,
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <box style={{ width: s(8), height: s(8), borderRadius: s(4), background: accentHex }} />
          </box>
          <box
            style={{
              width: s(46),
              height: s(46),
              borderRadius: s(23),
              background: "#151a24",
              borderWidth: 2,
              borderColor: "#556178",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <box style={{ width: s(20), height: s(20), borderRadius: s(10), background: bodyHex }} />
          </box>
        </box>
      );

    case "backpack":
      return (
        <column style={{ flexDirection: "column", alignItems: "center", width: s(86), height: s(98) }}>
          <box
            style={{
              width: s(30),
              height: s(12),
              borderRadius: s(6),
              borderWidth: Math.max(2, s(3)),
              borderColor: bodyHex,
              background: stageBg,
            }}
          />
          <box
            style={{
              width: s(74),
              height: s(84),
              borderRadius: s(18),
              background: bodyHex,
              borderWidth: 1,
              borderColor: "#4f5a70",
              padding: s(10),
              gap: s(8),
              alignItems: "center",
            }}
          >
            <box style={{ width: s(50), height: s(6), borderRadius: s(3), background: accentHex }} />
            <box
              style={{
                width: s(54),
                height: s(44),
                borderRadius: s(10),
                background: "#191f2b",
                borderWidth: 1,
                borderColor: "#39445a",
                padding: s(8),
                justifyContent: "flex-end",
                alignItems: "flex-end",
              }}
            >
              <box style={{ width: s(14), height: s(5), borderRadius: s(2), background: accentHex }} />
            </box>
          </box>
        </column>
      );

    case "watch":
      return (
        <column style={{ flexDirection: "column", alignItems: "center", width: s(72), height: s(102) }}>
          <box style={{ width: s(28), height: s(22), borderRadius: s(5), background: "#232938", borderWidth: 1, borderColor: "#414b61" }} />
          <row style={{ flexDirection: "row", alignItems: "center", width: s(66) }}>
            <box
              style={{
                width: s(58),
                height: s(58),
                borderRadius: s(29),
                background: "#10141d",
                borderWidth: Math.max(2, s(4)),
                borderColor: bodyHex,
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <box style={{ width: s(4), height: s(18), borderRadius: s(2), background: "#f3f5fa", marginBottom: s(6) }} />
              <box style={{ width: s(14), height: s(3), borderRadius: s(1), background: accentHex, marginLeft: s(12), marginTop: s(-10) }} />
            </box>
            <box style={{ width: s(7), height: s(12), borderRadius: s(2), background: accentHex }} />
          </row>
          <box style={{ width: s(28), height: s(22), borderRadius: s(5), background: "#232938", borderWidth: 1, borderColor: "#414b61" }} />
        </column>
      );

    case "mug":
      return (
        <row style={{ flexDirection: "row", alignItems: "center", width: s(96), height: s(82), justifyContent: "center" }}>
          <column style={{ flexDirection: "column", alignItems: "center", width: s(62) }}>
            <box
              style={{
                width: s(62),
                height: s(70),
                borderRadius: s(12),
                background: bodyHex,
                borderWidth: 1,
                borderColor: "#635a56",
                paddingTop: s(10),
                alignItems: "center",
                justifyContent: "space-between",
                paddingBottom: s(10),
              }}
            >
              <box style={{ width: s(42), height: s(5), borderRadius: s(2), background: accentHex }} />
              <box style={{ width: s(58), height: s(10), borderRadius: s(4), background: "#755a44" }} />
            </box>
          </column>
          <box
            style={{
              width: s(22),
              height: s(38),
              borderRadius: s(10),
              borderWidth: Math.max(2, s(5)),
              borderColor: bodyHex,
              background: stageBg,
              marginLeft: s(-8),
            }}
          />
        </row>
      );

    case "stand":
      return (
        <column style={{ flexDirection: "column", alignItems: "center", width: s(150), height: s(58), justifyContent: "flex-end" }}>
          <box
            style={{
              width: s(144),
              height: s(18),
              borderRadius: s(5),
              background: bodyHex,
              borderWidth: 1,
              borderColor: "#8c725a",
              paddingLeft: s(14),
              justifyContent: "center",
            }}
          >
            <box style={{ width: s(28), height: s(3), borderRadius: s(2), background: accentHex }} />
          </box>
          <row style={{ flexDirection: "row", justifyContent: "space-between", width: s(124) }}>
            <box style={{ width: s(10), height: s(28), borderRadius: s(3), background: "#2a3140", borderWidth: 1, borderColor: "#485268" }} />
            <box style={{ width: s(10), height: s(28), borderRadius: s(3), background: "#2a3140", borderWidth: 1, borderColor: "#485268" }} />
          </row>
        </column>
      );

    case "earbuds":
      return (
        <box
          style={{
            width: s(92),
            height: s(68),
            borderRadius: s(22),
            background: bodyHex,
            borderWidth: 1,
            borderColor: "#505a70",
            alignItems: "center",
            justifyContent: "space-between",
            paddingY: s(14),
          }}
        >
          <box style={{ width: s(74), height: s(3), borderRadius: s(2), background: "#141923" }} />
          <box style={{ width: s(8), height: s(8), borderRadius: s(4), background: accentHex }} />
        </box>
      );

    case "camera":
      return (
        <column style={{ flexDirection: "column", width: s(128), height: s(82) }}>
          <row style={{ flexDirection: "row", gap: s(8), paddingLeft: s(16), width: s(128) }}>
            <box style={{ width: s(18), height: s(8), borderRadius: s(3), background: "#202530" }} />
            <box style={{ width: s(12), height: s(8), borderRadius: s(3), background: accentHex }} />
          </row>
          <box
            style={{
              width: s(124),
              height: s(68),
              borderRadius: s(12),
              background: "#1c212c",
              borderWidth: 1,
              borderColor: "#4d5669",
              overflow: "hidden",
            }}
          >
            <row style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", width: s(124), height: s(20), background: bodyHex, paddingX: s(12) }}>
              <box style={{ width: s(22), height: s(9), borderRadius: s(3), background: "#151a24" }} />
              <box style={{ width: s(10), height: s(10), borderRadius: s(5), background: accentHex }} />
            </row>
            <row style={{ flexDirection: "row", justifyContent: "center", alignItems: "center", width: s(124), height: s(48) }}>
              <box
                style={{
                  width: s(44),
                  height: s(44),
                  borderRadius: s(22),
                  background: "#0d1118",
                  borderWidth: Math.max(2, s(4)),
                  borderColor: bodyHex,
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <box style={{ width: s(20), height: s(20), borderRadius: s(10), background: "#1c3354", borderWidth: 1, borderColor: "#4f8cff" }} />
              </box>
            </row>
          </box>
        </column>
      );

    case "sleeve":
      return (
        <box
          style={{
            width: s(136),
            height: s(86),
            borderRadius: s(10),
            background: bodyHex,
            borderWidth: 1,
            borderColor: "#634c3c",
            padding: s(10),
            justifyContent: "space-between",
          }}
        >
          <box style={{ width: s(116), height: s(26), borderRadius: s(6), background: "#1f1916", borderWidth: 1, borderColor: "#4f3e33", alignItems: "center", justifyContent: "center" }}>
            <box style={{ width: s(16), height: s(6), borderRadius: s(3), background: accentHex }} />
          </box>
          <row style={{ flexDirection: "row", justifyContent: "flex-end", width: s(116) }}>
            <box style={{ width: s(28), height: s(4), borderRadius: s(2), background: "#b99a7e" }} />
          </row>
        </box>
      );

    case "hoodie":
      return (
        <column style={{ flexDirection: "column", alignItems: "center", width: s(106), height: s(96) }}>
          <box style={{ width: s(40), height: s(18), borderRadius: s(14), background: bodyHex, borderWidth: 1, borderColor: "#505868" }} />
          <row style={{ flexDirection: "row", alignItems: "flex-start", width: s(102), justifyContent: "center" }}>
            <box style={{ width: s(18), height: s(58), borderRadius: s(8), background: bodyHex, borderWidth: 1, borderColor: "#444c5c", marginRight: s(2) }} />
            <box
              style={{
                width: s(58),
                height: s(74),
                borderRadius: s(10),
                background: bodyHex,
                borderWidth: 1,
                borderColor: "#505868",
                alignItems: "center",
                justifyContent: "space-between",
                paddingY: s(12),
              }}
            >
              <box style={{ width: s(14), height: s(6), borderRadius: s(3), background: accentHex }} />
              <box style={{ width: s(38), height: s(20), borderRadius: s(6), background: "#1a1f2b", borderWidth: 1, borderColor: "#3a4254" }} />
            </box>
            <box style={{ width: s(18), height: s(58), borderRadius: s(8), background: bodyHex, borderWidth: 1, borderColor: "#444c5c", marginLeft: s(2) }} />
          </row>
        </column>
      );
  }
}

export function Badge({
  label,
  tone = "neutral",
}: {
  label: string;
  tone?: "accent" | "success" | "warning" | "info" | "neutral";
}) {
  const theme = useTheme();
  const palette =
    tone === "accent"
      ? { bg: theme.dealRed, fg: "#ffffff", border: theme.dealRed }
      : tone === "success"
        ? { bg: theme.successSoft, fg: theme.success, border: "#a3d9cb" }
        : tone === "warning"
          ? { bg: theme.warningSoft, fg: theme.warning, border: "#f3c79c" }
          : tone === "info"
            ? { bg: theme.infoSoft, fg: theme.teal, border: "#a7d4de" }
            : { bg: theme.surfaceElevated, fg: theme.inkSecondary, border: theme.border };

  const estimatedWidth = Math.max(46, Math.round(label.length * 6.8 + 18));

  return (
    <box
      style={{
        width: estimatedWidth,
        paddingX: 8,
        paddingY: 3,
        borderRadius: 4,
        background: palette.bg,
        borderWidth: 1,
        borderColor: palette.border,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <p style={{ fontSize: 10, color: palette.fg, textAlign: "center" }}>{label}</p>
    </box>
  );
}

export function StarRating({ rating, count }: { rating: number; count?: number }) {
  const theme = useTheme();
  const filled = Math.round(rating);
  const stars = "★".repeat(Math.min(5, Math.max(0, filled))) + "☆".repeat(Math.max(0, 5 - filled));
  return (
    <row style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
      <p style={{ fontSize: 13, color: theme.amazonBuyOrange }}>{stars}</p>
      <p style={{ fontSize: 12, color: theme.teal }}>
        {rating.toFixed(1)}{count !== undefined ? ` (${count})` : ""}
      </p>
    </row>
  );
}

export function QuantityStepper({
  value,
  onChange,
  min = 1,
  max = 20,
}: {
  value: number;
  onChange: (next: number) => void;
  min?: number;
  max?: number;
}) {
  const theme = useTheme();
  const canDec = value > min;
  const canInc = value < max;
  return (
    <row
      style={{
        flexDirection: "row",
        alignItems: "center",
        width: 104,
        height: 32,
        borderRadius: 16,
        background: theme.surfaceElevated,
        borderWidth: 1,
        borderColor: theme.borderStrong,
        overflow: "hidden",
      }}
    >
      <box
        onClick={canDec ? () => onChange(value - 1) : undefined}
        style={{
          width: 32,
          height: 30,
          alignItems: "center",
          justifyContent: "center",
          cursor: canDec ? "pointer" : "default",
        }}
      >
        <p style={{ fontSize: 15, textAlign: "center", color: canDec ? theme.ink : theme.inkMuted }}>−</p>
      </box>
      <box style={{ width: 38, height: 30, alignItems: "center", justifyContent: "center" }}>
        <p style={{ fontSize: 13, textAlign: "center", color: theme.ink }}>{String(value)}</p>
      </box>
      <box
        onClick={canInc ? () => onChange(value + 1) : undefined}
        style={{
          width: 32,
          height: 30,
          alignItems: "center",
          justifyContent: "center",
          cursor: canInc ? "pointer" : "default",
        }}
      >
        <p style={{ fontSize: 15, textAlign: "center", color: canInc ? theme.ink : theme.inkMuted }}>+</p>
      </box>
    </row>
  );
}

export function EmptyState({
  title,
  message,
  actionLabel,
  onAction,
}: {
  title: string;
  message: string;
  actionLabel: string;
  onAction: () => void;
}) {
  const theme = useTheme();
  return (
    <box
      style={{
        padding: 44,
        borderRadius: 8,
        background: theme.surface,
        borderWidth: 1,
        borderColor: theme.border,
        alignItems: "center",
        gap: 10,
      }}
    >
      <p style={{ fontSize: 19, color: theme.ink }}>{title}</p>
      <p style={{ fontSize: 13, color: theme.inkSecondary }}>{message}</p>
      <box
        onClick={onAction}
        style={{
          marginTop: 8,
          width: Math.max(156, Math.round(actionLabel.length * 8 + 40)),
          paddingX: 20,
          paddingY: 10,
          borderRadius: 18,
          background: theme.amazonYellow,
          borderWidth: 1,
          borderColor: theme.amazonYellowBorder,
          alignItems: "center",
          justifyContent: "center",
          cursor: "pointer",
        }}
      >
        <p style={{ fontSize: 13, color: theme.ink, textAlign: "center" }}>{actionLabel}</p>
      </box>
    </box>
  );
}

export function SubNavPill({
  label,
  active,
  onClick,
  width,
  testId,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
  width?: number;
  testId?: string;
}) {
  const theme = useTheme();
  return (
    <box
      id={testId}
      className={active ? "nav-pill active" : "nav-pill"}
      data-active={active ? "true" : "false"}
      onClick={onClick}
      style={{
        width,
        paddingX: 10,
        paddingY: 6,
        borderRadius: 3,
        background: theme.headerSub,
        borderWidth: 1,
        borderColor: active ? "#ffffff" : theme.headerSub,
        cursor: "pointer",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <p style={{ fontSize: 12, color: "#ffffff", textAlign: "center" }}>{label}</p>
    </box>
  );
}
