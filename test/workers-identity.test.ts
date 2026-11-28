import type { ExecFileSyncOptionsWithStringEncoding } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { temporaryWorkspace } from "./workspace.js";

const { powershell, requireKoffi } = vi.hoisted(() => ({
  powershell:
    vi.fn<
      (
        file: string,
        args: string[],
        options: ExecFileSyncOptionsWithStringEncoding,
      ) => string
    >(),
  requireKoffi: vi.fn(() => {
    throw new Error("koffi is unavailable");
  }),
}));

vi.mock("node:module", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:module")>()),
  createRequire: () => requireKoffi,
}));

vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:child_process")>()),
  execFileSync: powershell,
}));

let identity: typeof import("../src/workers/identity.js");
let supervisorStatus: typeof import("../src/workers/process.js").supervisorStatus;
let requestSupervisorStop: typeof import("../src/workers/process.js").requestSupervisorStop;

beforeAll(async () => {
  // The identity module selects the platform at import time.
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", { value: "win32" });
  try {
    identity = await import("../src/workers/identity.js");
  } finally {
    if (platform) Object.defineProperty(process, "platform", platform);
  }
  ({ supervisorStatus, requestSupervisorStop } = await import(
    "../src/workers/process.js"
  ));
});

afterEach(() => powershell.mockReset());

it("reads Windows start ticks through PowerShell when koffi is unavailable", () => {
  powershell.mockReturnValue("638700000000000000\r\n");
  expect(identity.processIdentity(process.pid)).toBe("638700000000000000");
  expect(requireKoffi).toHaveBeenCalledWith("koffi");
  expect(powershell).toHaveBeenCalledWith(
    expect.stringMatching(/powershell\.exe$/iu),
    expect.arrayContaining([
      expect.stringContaining("StartTime.ToUniversalTime().Ticks"),
    ]),
    expect.objectContaining({ timeout: 20_000 }),
  );
});

it.runIf(process.platform === "win32")(
  "uses Windows PowerShell to verify a live process before orphan cleanup",
  async () => {
    const { execFileSync, spawn } =
      await vi.importActual<typeof import("node:child_process")>(
        "node:child_process",
      );
    powershell.mockImplementation((file, args, options) =>
      execFileSync(file, args, options),
    );
    const child = spawn(
      process.execPath,
      ["-e", "setInterval(() => {}, 1000)"],
      {
        stdio: "ignore",
        windowsHide: true,
      },
    );
    try {
      const pid = child.pid;
      if (!pid) throw new Error("Could not start the test process");
      const started = identity.processIdentity(pid);
      if (typeof started !== "string")
        throw new Error("Could not read the test process start ticks");
      identity.killOrphan(pid, "0");
      expect(identity.processIdentity(pid)).toBe(started);

      identity.killOrphan(pid, started);
      await once(child, "exit", { signal: AbortSignal.timeout(5_000) });
    } finally {
      child.kill();
    }
  },
  90_000,
);

it("keeps timed-out lookups unknown without reporting a reused PID as running", () => {
  const { workspace, cleanup } = temporaryWorkspace();
  const recorded = "638700000000000000";
  powershell.mockImplementation(() => {
    throw Object.assign(new Error("timed out"), { code: "ETIMEDOUT" });
  });
  try {
    mkdirSync(workspace.logs, { recursive: true });
    writeFileSync(
      join(workspace.logs, "workers.pid"),
      JSON.stringify({ pid: process.pid, identity: recorded, workers: [] }),
    );
    expect(identity.processIdentity(process.pid)).toBe(
      identity.unknownIdentity,
    );
    expect(supervisorStatus(workspace)).toMatchObject({ running: false });
    powershell.mockClear();
    expect(() => identity.killOrphan(process.pid, recorded)).toThrow(/koffi/u);
    expect(powershell).toHaveBeenCalledTimes(1);
    expect(powershell.mock.calls[0]?.[1]).toEqual(
      expect.arrayContaining([
        expect.stringContaining(`if ($identity -ceq '${recorded}'`),
      ]),
    );
  } finally {
    cleanup();
  }
});

it("signals stop to a supervisor whose identity cannot be verified", async () => {
  const { workspace, cleanup } = temporaryWorkspace();
  const recorded = "638700000000000000";
  const marker = join(workspace.logs, "workers.stop");
  try {
    (await import("../src/store/index.js")).Store.open(workspace, {
      create: true,
    }).close();
    mkdirSync(workspace.logs, { recursive: true });
    writeFileSync(
      join(workspace.logs, "workers.pid"),
      JSON.stringify({
        pid: process.pid,
        identity: recorded,
        session: "s1",
        workers: [],
      }),
    );
    // Lookups time out until the supervisor reads the stop marker and exits.
    powershell.mockImplementation(() => {
      if (existsSync(marker)) return "638700000000000001";
      throw Object.assign(new Error("timed out"), { code: "ETIMEDOUT" });
    });
    expect(supervisorStatus(workspace)).toEqual({
      running: false,
      stopped: false,
      rehearsal: false,
      unverified_pid: process.pid,
    });
    await expect(requestSupervisorStop(workspace)).resolves.toEqual({
      running: false,
    });
    expect(readFileSync(marker, "utf8")).toBe("s1");
  } finally {
    cleanup();
  }
});
