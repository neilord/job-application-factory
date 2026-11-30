import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";

const [scene, outDir, fps, dur] = [
  process.argv[2],
  process.argv[3],
  Number(process.argv[4]),
  Number(process.argv[5]),
];
const chrome = spawn(
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  [
    "--headless=new",
    "--remote-debugging-port=9333",
    "--hide-scrollbars",
    "--force-device-scale-factor=1",
    "--window-size=960,540",
    `--user-data-dir=${outDir}/../prof`,
    "about:blank",
  ],
  { stdio: "ignore" },
);
let targets;
for (let k = 0; k < 60; k++) {
  try {
    targets = await (await fetch("http://127.0.0.1:9333/json")).json();
    if (targets.some((t) => t.type === "page")) break;
  } catch {}
  await new Promise((r) => setTimeout(r, 500));
}
const ws = new WebSocket(
  targets.find((t) => t.type === "page").webSocketDebuggerUrl,
);
await new Promise((r) => (ws.onopen = r));
let id = 0;
const pend = new Map();
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pend.has(m.id)) {
    pend.get(m.id)(m);
    pend.delete(m.id);
  }
};
const send = (method, params = {}) =>
  new Promise((r) => {
    const i = ++id;
    pend.set(i, r);
    ws.send(JSON.stringify({ id: i, method, params }));
  });
await send("Emulation.setDeviceMetricsOverride", {
  width: 960,
  height: 540,
  deviceScaleFactor: 1,
  mobile: false,
});
await send("Page.enable");
await send("Page.navigate", { url: `file://${scene}` });
await new Promise((r) => setTimeout(r, 1000));
const n = Math.round(fps * dur);
for (let i = 0; i < n; i++) {
  await send("Runtime.evaluate", {
    expression: `render(${(i / fps).toFixed(3)})`,
  });
  const s = await send("Page.captureScreenshot", { format: "png" });
  writeFileSync(
    `${outDir}/f${String(i).padStart(4, "0")}.png`,
    Buffer.from(s.result.data, "base64"),
  );
}
ws.close();
chrome.kill();
console.log("frames", n);
