import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { Cdp } from "../../dist/browser/cdp.js";
import { findChrome } from "../../dist/browser/executable.js";

const chrome = findChrome();
if (!chrome) throw new Error("Chrome unavailable");
if (process.platform === "win32") {
  console.log(
    execFileSync("whoami.exe", ["/groups"], { encoding: "utf8" })
      .split("\n")
      .filter((line) => line.includes("Mandatory Level"))
      .join("\n"),
  );
}
for (const extra of [
  [],
  ["--disable-gpu"],
  [],
  ["--disable-gpu"],
  [],
  ["--disable-gpu"],
]) {
  const profile = await mkdtemp(join(tmpdir(), "jaf diagnostic "));
  const logfile = join(profile, "diagnostic.log");
  const started = performance.now();
  const child = spawn(
    chrome,
    [
      `--user-data-dir=${profile}`,
      "--remote-debugging-address=127.0.0.1",
      "--remote-debugging-port=0",
      "--no-first-run",
      "--no-default-browser-check",
      "--headless",
      "--disable-background-networking",
      "--enable-logging",
      "--v=1",
      `--log-file=${logfile}`,
      ...extra,
      "about:blank",
    ],
    { detached: true, stdio: ["ignore", "ignore", "pipe"], windowsHide: true },
  );
  let stderr = "";
  child.stderr.on("data", (data) => {
    stderr = (stderr + data).slice(-2000);
  });
  let ended;
  child.once("exit", (code, signal) => {
    ended = { code, signal };
  });
  const exited = once(child, "exit");
  let ready = false;
  try {
    while (!ended && performance.now() - started < 8_000) {
      const endpoint = await readFile(
        join(profile, "DevToolsActivePort"),
        "utf8",
      ).catch(() => "");
      if (/^\d+\r?\n\/devtools\/browser\/[\da-z-]+$/iu.test(endpoint.trim())) {
        const [port, path] = endpoint.trim().split(/\r?\n/u);
        const cdp = await Cdp.connect(`ws://127.0.0.1:${port}${path}`);
        ready = true;
        try {
          await cdp.send("Browser.close").catch(() => {});
        } finally {
          cdp.close();
        }
        break;
      }
      await setTimeout(100);
    }
    console.log(
      JSON.stringify({
        flags: extra,
        ready,
        ended,
        elapsed: Math.round(performance.now() - started),
      }),
    );
    if (!ready) {
      console.log(JSON.stringify(await readdir(profile)));
      console.log(stderr);
      const log = await readFile(logfile, "utf8").catch(() => "");
      console.log(log.slice(-9000).split(profile).join("<fixture profile>"));
    }
  } finally {
    if (ready && !ended) await Promise.race([exited, setTimeout(3_000)]);
    if (!ended) child.kill("SIGKILL");
    await exited;
    child.stderr.destroy();
    await rm(profile, { recursive: true, force: true, maxRetries: 10 }).catch(
      (error) => console.log(error.code),
    );
  }
}
