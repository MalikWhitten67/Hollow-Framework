import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const installerScript = resolve(import.meta.dir, "..", "scripts", "installers.ts");
const tempRoot = mkdtempSync(join(tmpdir(), "hollow-installers-test-"));
afterAll(() => rmSync(tempRoot, { recursive: true, force: true }));

function stageLinuxPackage(root: string): { exitCode: number | null; output: string } {
  const emptyBin = join(root, "empty-bin");
  const emptyHome = join(root, "empty-home");
  mkdirSync(emptyBin, { recursive: true });
  mkdirSync(emptyHome, { recursive: true });
  const result = Bun.spawnSync(
    [
      process.execPath,
      installerScript,
      "--target=linux",
      "--format=deb,appimage",
      "--skip-build",
      "--no-install-tools",
      "--arch=x64",
      `--app-root=${root}`,
    ],
    {
      cwd: root,
      // --no-install-tools plus an empty PATH and home folder make every
      // external packaging tool "missing" (including a previously downloaded
      // appimagetool in ~/.local/bin), so the run deterministically only
      // stages the definitions and exits non-zero.
      env: { ...process.env, PATH: emptyBin, HOME: emptyHome, USERPROFILE: emptyHome },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const decoder = new TextDecoder();
  const output =
    (result.stdout ? decoder.decode(result.stdout) : "") +
    (result.stderr ? decoder.decode(result.stderr) : "");
  return { exitCode: result.exitCode, output };
}

const appRoot = join(tempRoot, "app");
mkdirSync(join(appRoot, "dist"), { recursive: true });
writeFileSync(
  join(appRoot, "package.json"),
  JSON.stringify({
    name: "demo-app",
    version: "1.2.3",
    description: "Demo app",
    hollow: { name: "DemoApp", appName: "Demo App" },
  }),
);
writeFileSync(join(appRoot, "dist", "DemoApp"), "#!/bin/sh\nexit 0\n");
const staged = stageLinuxPackage(appRoot);

test("Linux .deb declares the GTK/GStreamer runtime and codec packages", () => {
  const controlPath = join(appRoot, "build", "installers", "linux", "deb", "demo-app_1.2.3_amd64", "DEBIAN", "control");
  expect(existsSync(controlPath)).toBe(true);
  const control = readFileSync(controlPath, "utf8");
  expect(control).toContain(
    "Depends: libx11-6, libcairo2, libgtk-3-0, libgstreamer1.0-0, libgstreamer-plugins-base1.0-0, gstreamer1.0-plugins-base, gstreamer1.0-plugins-good",
  );
  expect(control).toContain("Recommends: gstreamer1.0-plugins-bad, gstreamer1.0-plugins-ugly, gstreamer1.0-libav");
  expect(control).toContain("Package: demo-app");
});

test("AppImage AppRun points GStreamer at the bundled runtime when present", () => {
  const appDir = join(appRoot, "build", "installers", "linux", "appimage", "DemoApp.AppDir");
  const appRunPath = join(appDir, "AppRun");
  expect(existsSync(appRunPath)).toBe(true);
  const appRun = readFileSync(appRunPath, "utf8");
  expect(appRun).toContain('GST_HOME="$HERE/usr/lib/hollow-gstreamer"');
  expect(appRun).toContain('if [ -d "$GST_HOME/lib/gstreamer-1.0" ]; then');
  expect(appRun).toContain('export LD_LIBRARY_PATH="$GST_HOME/lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"');
  expect(appRun).toContain('export GST_PLUGIN_SYSTEM_PATH_1_0="$GST_HOME/lib/gstreamer-1.0"');
  expect(appRun).toContain('export GST_PLUGIN_SCANNER="$GST_HOME/libexec/gst-plugin-scanner"');
  expect(appRun).toContain("demo-app-gstreamer-registry.bin");
  expect(appRun).toContain('exec "$HERE/usr/bin/DemoApp" "$@"');
  // The bundle directory only exists when the packaging host has GStreamer.
  if (process.platform !== "linux") {
    expect(existsSync(join(appDir, "usr", "lib", "hollow-gstreamer"))).toBe(false);
  }
  expect(staged.exitCode).toBe(1);
  expect(staged.output).toContain("2 installer(s) not built");
});
