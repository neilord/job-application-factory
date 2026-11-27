import { spawn } from "node:child_process";
import { afterEach, expect, it, vi } from "vitest";
import { startBrowser } from "../src/browser/index.js";
import { temporaryWorkspace } from "./workspace.js";

vi.mock("../src/browser/executable.js", () => ({
  findChrome: () => process.execPath,
}));

const scripts = vi.hoisted(() => [] as string[]);

vi.mock("node:child_process", async (importOriginal) => {
  const { spawn: original } =
    await importOriginal<typeof import("node:child_process")>();
  return {
    spawn: vi.fn((_command, args, options) =>
      original(
        process.execPath,
        [
          "-e",
          scripts.shift() ??
            "process.stderr.write('x'.repeat(5000) + '\\nFixture: no usable sandbox\\n'); process.exitCode = 23",
          "--",
          ...args,
        ],
        options,
      ),
    ),
  };
});

afterEach(() => {
  scripts.length = 0;
  vi.clearAllMocks();
});

it("reports an early Chrome exit and recent stderr before the startup timeout", async () => {
  const { workspace, cleanup } = temporaryWorkspace();
  try {
    const started = Date.now();
    await expect(startBrowser(workspace, true)).rejects.toMatchObject({
      code: "BROWSER",
      message: expect.stringMatching(
        /exited with code 23\.[\s\S]*no usable sandbox/,
      ),
    });
    expect(Date.now() - started).toBeLessThan(8_000);
    expect(vi.mocked(spawn).mock.calls[0]?.[1]).not.toContain("--no-sandbox");

    const error = await startBrowser(workspace, true, true).catch(
      (failure: Error) => failure,
    );
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message.length).toBeLessThan(4_500);
    expect(vi.mocked(spawn).mock.calls[1]?.[1]).toEqual(
      expect.arrayContaining(["--headless", "--no-sandbox"]),
    );
  } finally {
    cleanup();
  }
}, 10_000);

it("restarts a stalled headless launch with software rendering", async () => {
  const { workspace, cleanup } = temporaryWorkspace();
  scripts.push("setInterval(() => {}, 1_000)");
  try {
    await expect(startBrowser(workspace, true)).rejects.toMatchObject({
      code: "BROWSER",
      message: expect.stringContaining("exited with code 23"),
    });
    expect(spawn).toHaveBeenCalledTimes(2);
    expect(vi.mocked(spawn).mock.calls[0]?.[1]).not.toContain("--disable-gpu");
    expect(vi.mocked(spawn).mock.calls[1]?.[1]).toContain("--disable-gpu");
  } finally {
    cleanup();
  }
}, 20_000);
