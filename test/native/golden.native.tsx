/**
 * Golden-image (screenshot) tests per backend.
 *
 * Each fixture renders only solid boxes, rounded rectangles and translucent
 * fills (no text, gradients, shadows or borders) so the captured pixels are
 * stable across platforms. The test opens a real native window, captures the
 * client area from the OS and compares it against a committed PNG under
 * test/golden/<platform>/.
 *
 * Run explicitly after building the native library:
 *   bun run build
 *   bun run test:native
 *
 * To refresh the committed goldens on a platform whose output changed:
 *   HOLLOW_GOLDEN_UPDATE=1 bun test ./test/native/golden.native.tsx
 */
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import "../../index";
import { createWindow, type HollowWindow } from "../../runtime/hollow";
import { resetComponentInstances } from "../../runtime/component";
import {
  REPO_ROOT,
  capturePaintedWindow,
  displayScale,
  nativeSkipReason,
  physicalClientSize,
  waitForNativeWindow,
} from "./harness";
import { compareImages, decodePng, encodePngRgba } from "./png";

const skipReason = nativeSkipReason();
const maybeTest = skipReason ? test.skip : test;
const PLATFORM = process.platform === "win32" ? "win32" : process.platform === "linux" ? "linux" : process.platform;
const GOLDEN_DIR = join(REPO_ROOT, "test", "golden", PLATFORM);
const UPDATE = process.env.HOLLOW_GOLDEN_UPDATE === "1";

// Tolerances: exact within a backend; generous enough for cross-backend
// anti-aliasing on rounded corners (Linux goldens are seeded from Windows).
const CHANNEL_TOLERANCE = 24;
const MAX_MISMATCH_RATIO = 0.03;

function BlocksScene() {
  return (
    <box
      style={{
        width: "100%",
        height: "100%",
        background: "#f8fafc",
        padding: 16,
        flexDirection: "column",
        alignItems: "flex-start",
        justifyContent: "flex-start",
      }}
    >
      <box style={{ flexDirection: "row" }}>
        <box style={{ width: 96, height: 80, background: "#1d4ed8", borderRadius: 12, padding: 12 }}>
          <box style={{ width: 40, height: 32, background: "rgba(15, 23, 42, 0.5)", borderRadius: 4 }} />
        </box>
        <box style={{ width: 96, height: 80, background: "#f97316", borderRadius: 40, marginLeft: 16 }} />
      </box>
      <box style={{ flexDirection: "row", marginTop: 16 }}>
        <box style={{ width: 100, height: 32, background: "#10b981", borderRadius: 8 }} />
        <box style={{ width: 96, height: 32, background: "#ffffff", borderRadius: 6, marginLeft: 12 }} />
      </box>
    </box>
  );
}

function SplitScene() {
  return (
    <box style={{ width: "100%", height: "100%", background: "#ffffff", flexDirection: "row", padding: 0 }}>
      <box style={{ width: 80, height: 120, background: "#dc2626" }} />
      <box
        style={{
          width: 80,
          height: 120,
          background: "#2563eb",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <box style={{ width: 40, height: 40, background: "#facc15", borderRadius: 20 }} />
      </box>
    </box>
  );
}

interface Scene {
  name: string;
  width: number;
  height: number;
  component: () => any;
}

const SCENES: Scene[] = [
  { name: "blocks", width: 240, height: 160, component: BlocksScene },
  { name: "split", width: 160, height: 120, component: SplitScene },
];

let win: HollowWindow | null = null;
let running: Promise<void> | null = null;

async function openScene(scene: Scene, title: string): Promise<void> {
  win = await createWindow(scene.component, {
    width: scene.width,
    height: scene.height,
    padding: 0,
    title,
  });
  running = win.run();
  running.catch(() => {});
  await waitForNativeWindow(title);
}

afterEach(async () => {
  if (win) {
    try { win.close(); } catch { /* already closed */ }
    try { await running; } catch { /* ignore */ }
    win = null;
    running = null;
  }
  resetComponentInstances();
});

if (skipReason) {
  console.warn("golden image tests skipped: " + skipReason);
}

describe("golden screenshots of real native windows", () => {
  for (const scene of SCENES) {
    maybeTest(
      "matches the committed " + scene.name + " golden image",
      async () => {
        if ((await displayScale()) !== 1) {
          console.warn("golden image test skipped: display scale is not 1");
          return;
        }
        const title = "Hollow Golden " + scene.name;
        await openScene(scene, title);
        const size = await physicalClientSize(title);
        if (size.scale !== 1 || size.width !== scene.width || size.height !== scene.height) {
          console.warn(
            "golden image test skipped: physical client " + size.width + "x" + size.height +
              " at scale " + size.scale + " does not match logical " + scene.width + "x" + scene.height,
          );
          return;
        }

        const capture = await capturePaintedWindow(title);
        expect(capture.width).toBe(scene.width);
        expect(capture.height).toBe(scene.height);

        const goldenPath = join(GOLDEN_DIR, scene.name + ".png");
        if (UPDATE) {
          mkdirSync(GOLDEN_DIR, { recursive: true });
          writeFileSync(goldenPath, encodePngRgba(capture));
          return;
        }
        if (!existsSync(goldenPath)) {
          const saved = join(tmpdir(), "hollow-golden-" + PLATFORM + "-" + scene.name + ".png");
          writeFileSync(saved, encodePngRgba(capture));
          throw new Error(
            "Missing golden image " + goldenPath + ". Run with HOLLOW_GOLDEN_UPDATE=1 to create it " +
              "(current capture saved to " + saved + ").",
          );
        }

        const expected = decodePng(new Uint8Array(readFileSync(goldenPath)));
        const comparison = compareImages(capture, expected, {
          channelTolerance: CHANNEL_TOLERANCE,
          maxMismatchRatio: MAX_MISMATCH_RATIO,
        });
        if (!comparison.ok) {
          const saved = join(tmpdir(), "hollow-golden-" + PLATFORM + "-" + scene.name + "-actual.png");
          writeFileSync(saved, encodePngRgba(capture));
          throw new Error(
            "Golden image mismatch for " + scene.name + ": " +
              comparison.mismatchedPixels + " of " + comparison.width * comparison.height +
              " pixels differ (" + (comparison.mismatchRatio * 100).toFixed(2) + "%, max delta " +
              comparison.maxDelta + ", bbox " + JSON.stringify(comparison.boundingBox) + "). " +
              "Actual capture saved to " + saved + ".",
          );
        }
        expect(comparison.ok).toBe(true);
      },
      30000,
    );
  }
});
