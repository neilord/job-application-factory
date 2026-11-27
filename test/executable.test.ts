import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { findAgentCli } from "../src/agents/run.js";
import { findChrome, resolveExecutable } from "../src/browser/executable.js";
import { temporaryWorkspace } from "./workspace.js";

const windowsBin = String.raw`C:\Program Files\Example\bin`;
const node = String.raw`C:\Node\node.exe`;

function windows(files: Record<string, string>) {
  return {
    platform: "win32" as const,
    env: { Path: `"${windowsBin}"`, PATHEXT: ".JS;.CMD;.BAT;.EXE" },
    node,
    isExecutable: (path: string) => Object.hasOwn(files, path),
    readText: (path: string) => files[path] ?? "",
  };
}

it("finds a standard macOS Chromium bundle even when PATH is empty", () => {
  const bundle = "/Applications/Chromium.app/Contents/MacOS/Chromium";
  expect(
    findChrome({
      platform: "darwin",
      env: {},
      isExecutable: (path: string) => path === bundle,
    }),
  ).toBe(bundle);
});

it("uses the native agent executable ahead of a batch shim in the same directory", () => {
  const native = `${windowsBin}\\codex.exe`;
  expect(
    resolveExecutable(
      ["codex"],
      windows({
        [`${windowsBin}\\codex.cmd`]: "Unsupported batch script",
        [native]: "",
      }),
    ),
  ).toMatchObject({ path: native, command: native, args: [] });
});

it("skips a broken cmd shim and resolves a launchable bat shim without a shell", () => {
  const script = `${windowsBin}\\node_modules\\example\\cli.mjs`;
  const shim = `${windowsBin}\\claude.bat`;
  expect(
    resolveExecutable(
      ["claude"],
      windows({
        [`${windowsBin}\\claude.cmd`]: 'node "%~dp0missing.js" %*',
        [shim]: 'node "%~dp0node_modules\\example\\cli.mjs" %*',
        [script]: "",
      }),
    ),
  ).toEqual({ path: shim, command: node, args: [script] });
});

it("resolves the direct Node entry from an npm cmd shim", () => {
  const shim = `${windowsBin}\\claude.cmd`;
  const script = `${windowsBin}\\node_modules\\example\\cli.js`;
  expect(
    resolveExecutable(
      ["claude"],
      windows({
        [shim]:
          '@ECHO off\r\nendLocal & "%_prog%" "%dp0%\\node_modules\\example\\cli.js" %*\r\n',
        [script]: "",
      }),
    ),
  ).toEqual({ path: shim, command: node, args: [script] });
});

it("falls back to node when a legacy cmd-shim has no sibling node.exe", () => {
  const shim = `${windowsBin}\\codex.cmd`;
  const script = `${windowsBin}\\node_modules\\example\\cli.js`;
  const legacy = [
    '@IF EXIST "%~dp0\\node.exe" (',
    '  "%~dp0\\node.exe"  "%~dp0\\node_modules\\example\\cli.js" %*',
    ") ELSE (",
    "  @SETLOCAL",
    "  @SET PATHEXT=%PATHEXT:;.JS;=;%",
    '  node  "%~dp0\\node_modules\\example\\cli.js" %*',
    ")",
  ].join("\r\n");
  expect(
    resolveExecutable(["codex"], windows({ [shim]: legacy, [script]: "" })),
  ).toEqual({ path: shim, command: node, args: [script] });
  const bundled = `${windowsBin}\\node.exe`;
  expect(
    resolveExecutable(
      ["codex"],
      windows({ [shim]: legacy, [script]: "", [bundled]: "" }),
    ),
  ).toEqual({ path: shim, command: bundled, args: [script] });
});

it("resolves a quoted Node path using the explicit Windows PATH override", () => {
  const shim = `${windowsBin}\\codex.cmd`;
  const script = `${windowsBin}\\node_modules\\example\\cli.mjs`;
  const runtime = String.raw`C:\Program Files\Node.js\node.exe`;
  expect(
    resolveExecutable(["codex"], {
      ...windows({
        [shim]: `@ECHO OFF\r\n"${runtime}" "%~dp0node_modules\\example\\cli.mjs" %*\r\n`,
        [script]: "",
        [runtime]: "",
      }),
      env: { Path: String.raw`C:\Other`, PATH: windowsBin },
    }),
  ).toEqual({ path: shim, command: runtime, args: [script] });
});

it("resolves a Windows Chromium wrapper to the native launcher and ignores unsupported commands", () => {
  const native = String.raw`C:\Program Files\Chromium\chrome.exe`;
  expect(
    findChrome(
      windows({
        [`${windowsBin}\\chrome.cmd`]: `@"${native}" %*`,
        [native]: "",
      }),
    ),
  ).toBe(native);
  const local = `${windowsBin}\\tools\\browser.exe`;
  expect(
    findChrome(
      windows({
        [`${windowsBin}\\chromium.cmd`]:
          'endLocal & "%dp0%\\tools\\browser.exe" %*',
        [local]: "",
      }),
    ),
  ).toBe(local);
  const unsupported = windows({
    [`${windowsBin}\\chrome.cmd`]: "echo fake",
    [`${windowsBin}\\chrome.js`]: "unconfigured file association",
  });
  expect(findChrome(unsupported)).toBeUndefined();
});

it.skipIf(process.platform !== "win32")(
  "requires launchable Windows agents and executes a resolved native Chromium wrapper",
  () => {
    const temp = temporaryWorkspace();
    try {
      const bin = join(temp.workspace.root, "wrapper path");
      mkdirSync(bin);
      writeFileSync(join(bin, "claude.cmd"), '@node "%~dp0missing.js" %*\r\n');
      writeFileSync(join(bin, "chrome.bat"), '@"%~dp0chromium.exe" %*\r\n');
      const native = join(bin, "chromium.exe");
      copyFileSync(process.execPath, native);
      const env = { Path: bin, PATHEXT: ".CMD;.BAT;.EXE" };
      expect(findAgentCli("claude", env)).toBeNull();
      expect(findChrome({ env })).toBe(native);
      expect(
        execFileSync(native, ["--version"], { encoding: "utf8" }).trim(),
      ).toBe(process.version);
    } finally {
      temp.cleanup();
    }
  },
);
