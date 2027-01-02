/**
 * UI-level interaction tests driving a real native window.
 *
 * Run explicitly after building the native library:
 *   bun run build
 *   bun run test:native
 *
 * The tests create a real OS window through the Bun host, inject input at the
 * operating-system level (PostMessage on Windows, xdotool on Linux) and assert
 * that the runtime reacts: state updates, window title changes and text input.
 */
import { afterEach, describe, expect, test } from "bun:test";
import "../../index";
import { createWindow, type HollowWindow } from "../../runtime/hollow";
import { useState, useEffect } from "../../runtime/hooks";
import { setWindowTitle, getWindowState } from "../../runtime/window";
import { resetComponentInstances } from "../../runtime/component";
import { Button } from "../../runtime/components/primitives";
import { TextInput } from "../../runtime/components/TextInput";
import {
  clickWindow,
  nativeSkipReason,
  pressKey,
  sleep,
  typeText,
  waitFor,
  waitForNativeWindow,
} from "./harness";

const skipReason = nativeSkipReason();
const maybeTest = skipReason ? test.skip : test;

const state = { count: 0, text: "" };

function InteractionApp({ baseTitle }: { baseTitle: string }) {
  const [count, setCount] = useState(0);
  const [text, setText] = useState("");
  state.count = count;
  state.text = text;
  useEffect(() => {
    setWindowTitle(baseTitle + " " + count);
  }, [count]);
  return (
    <box style={{ width: "100%", height: "100%", background: "#ffffff", padding: 20, flexDirection: "column", alignItems: "flex-start", justifyContent: "flex-start" }}>
      <Button id="increment" onClick={() => setCount((value) => value + 1)} style={{ width: 140, height: 40, padding: 0 }}>
        Increment
      </Button>
      <TextInput
        id="name"
        value={text}
        onChange={setText}
        width={160}
        style={{ width: 160, height: 32, marginTop: 16 }}
      />
    </box>
  );
}

function SimpleApp({ label }: { label: string }) {
  return (
    <box style={{ width: "100%", height: "100%", background: "#f1f5f9", padding: 10 }}>
      <text id="label" style={{ color: "#0f172a", fontSize: 16 }}>{label}</text>
    </box>
  );
}

let win: HollowWindow | null = null;
let running: Promise<void> | null = null;

async function openApp(
  root: () => any,
  options: { width: number; height: number; title: string },
  renderedTitle = options.title,
): Promise<HollowWindow> {
  win = await createWindow(root, options);
  running = win.run();
  running.catch(() => {});
  await waitForNativeWindow(renderedTitle);
  return win;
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
  console.warn("native UI tests skipped: " + skipReason);
}

describe("real native window interactions", () => {
  maybeTest("opens a real OS window with the requested title and client size", async () => {
    const title = "Hollow Native Open";
    await openApp(() => <SimpleApp label="Hello" />, { width: 320, height: 200, title });
    const handle = await waitForNativeWindow(title);
    expect(handle).toBeGreaterThan(0);

    const windowState = await waitFor(
      () => {
        const current = getWindowState();
        return current && current.title === title ? current : null;
      },
      "runtime window state",
    );
    expect(windowState.title).toBe(title);
    expect(windowState.width).toBe(320);
    expect(windowState.height).toBe(200);
  }, 20000);

  maybeTest("OS-level mouse clicks activate a real button and update the native window title", async () => {
    const baseTitle = "Hollow Native Click";
    state.count = 0;
    await openApp(
      () => <InteractionApp baseTitle={baseTitle} />,
      { width: 260, height: 180, title: baseTitle },
      baseTitle + " 0",
    );
    await waitFor(() => getWindowState()?.title === baseTitle + " 0", "initial title");

    // The runtime centres a 180x100 root in the 260x180 client (40 px window
    // padding); with its own 20 px padding the button lands at (60,60)-(200,100).
    await clickWindow(baseTitle + " 0", 130, 80);
    await waitFor(() => state.count === 1, "first click to increment the counter");
    await waitFor(() => getWindowState()?.title === baseTitle + " 1", "native title after first click");

    await clickWindow(baseTitle + " 1", 130, 80);
    await waitFor(() => state.count === 2, "second click to increment the counter");
    await waitFor(() => getWindowState()?.title === baseTitle + " 2", "native title after second click");

    // A click on empty window space must not activate the button.
    await clickWindow(baseTitle + " 2", 20, 20);
    await sleep(150);
    expect(state.count).toBe(2);
  }, 30000);

  maybeTest("OS-level keyboard Enter activates the focused button and typing reaches a text input", async () => {
    const baseTitle = "Hollow Native Keys";
    state.count = 0;
    state.text = "";
    await openApp(
      () => <InteractionApp baseTitle={baseTitle} />,
      { width: 260, height: 180, title: baseTitle },
      baseTitle + " 0",
    );
    await waitFor(() => getWindowState()?.title === baseTitle + " 0", "initial title");

    // Clicking focuses the button; Enter then activates it through the keyboard path.
    await clickWindow(baseTitle + " 0", 130, 80);
    await waitFor(() => state.count === 1, "click to focus and activate the button");
    await waitFor(() => getWindowState()?.title === baseTitle + " 1", "title after click");
    await pressKey(baseTitle + " 1", "Enter");
    await waitFor(() => state.count === 2, "Enter key to activate the focused button");
    await waitFor(() => getWindowState()?.title === baseTitle + " 2", "title after keyboard activation");

    // Tab moves focus to the text input; typed characters arrive as text input.
    await pressKey(baseTitle + " 2", "Tab");
    await sleep(80);
    await typeText(baseTitle + " 2", "hi");
    await waitFor(() => state.text === "hi", "typed text to reach the input");
  }, 30000);

  maybeTest("closing the real window resolves run() and clears window state", async () => {
    const title = "Hollow Native Close";
    await openApp(() => <SimpleApp label="Closing" />, { width: 240, height: 160, title });
    expect(getWindowState()?.title).toBe(title);
    win!.close();
    const current = running;
    win = null;
    running = null;
    await waitFor(() => getWindowState() === null, "window state to clear after close");
    if (current) await current;
    await waitFor(
      async () => {
        try {
          await waitForNativeWindow(title, 50);
          return false;
        } catch {
          return true;
        }
      },
      "native window to disappear",
    );
  }, 20000);
});
