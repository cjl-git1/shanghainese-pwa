// 零依赖的 headless Chrome 驱动（Chrome DevTools Protocol，Node 22+ 自带 WebSocket）。
// 供 scripts/e2e_full.mjs（全流程点按测试）和 scripts/verify_audio.mjs（全部音频浏览器解码检查）复用。
import { spawn } from "node:child_process";
import { mkdtempSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CANDIDATES = [
  process.env.CHROME_PATH,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
].filter(Boolean);

export function findChrome() {
  for (const p of CANDIDATES) if (existsSync(p)) return p;
  throw new Error("找不到 Chrome/Edge，可用环境变量 CHROME_PATH 指定");
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export { sleep };

export async function launch({ width = 390, height = 844, mobile = true, deviceScaleFactor = 2 } = {}) {
  const profile = mkdtempSync(join(tmpdir(), "shx-cdp-"));
  const port = 9400 + Math.floor(Math.random() * 400);
  const proc = spawn(
    findChrome(),
    [
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--no-default-browser-check",
      "--autoplay-policy=no-user-gesture-required",
      "--use-fake-device-for-media-stream",
      "--use-fake-ui-for-media-stream",
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profile}`,
      `--window-size=${width},${height}`,
      "about:blank",
    ],
    { stdio: "ignore" }
  );
  let target = null;
  for (let i = 0; i < 80 && !target; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      target = list.find((t) => t.type === "page");
    } catch {}
    if (!target) await sleep(150);
  }
  if (!target) {
    proc.kill();
    throw new Error("Chrome 启动失败");
  }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, j) => {
    ws.addEventListener("open", r);
    ws.addEventListener("error", j);
  });
  let id = 0;
  const pending = new Map();
  const handlers = [];
  const listeners = {};
  ws.addEventListener("message", (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      pending.get(m.id)(m);
      pending.delete(m.id);
    } else if (m.method) {
      for (const h of handlers) h(m);
      (listeners[m.method] || []).forEach((f) => f(m.params));
    }
  });
  const send = (method, params = {}) =>
    new Promise((res) => {
      const i = ++id;
      pending.set(i, res);
      ws.send(JSON.stringify({ id: i, method, params }));
    });
  const on = (method, fn) => {
    (listeners[method] = listeners[method] || []).push(fn);
  };
  await send("Runtime.enable");
  await send("Page.enable");
  await send("Network.enable");
  await send("Log.enable");
  await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor, mobile });

  const consoleErrors = [];
  const pageErrors = [];
  const requests = []; // {url, status, ok, type, failed, ms, bytes} — requestWillBeSent → responseReceived / loadingFailed
  const reqByCdpId = new Map();
  on("Network.requestWillBeSent", (p) => {
    const r = { cdpId: p.requestId, url: p.request.url, method: p.request.method, type: p.type, t0: p.timestamp, status: 0, ok: false, failed: false, bytes: 0, cached: false };
    reqByCdpId.set(p.requestId, r);
    requests.push(r);
  });
  on("Network.responseReceived", (p) => {
    const r = reqByCdpId.get(p.requestId);
    if (!r) return;
    r.status = p.response.status;
    r.ok = p.response.status >= 200 && p.response.status < 400;
    r.fromCache = !!p.response.fromDiskCache || !!p.response.fromMemoryCache || p.response.status === 304;
    r.mime = p.response.mimeType;
    r.ms = Math.round((p.timestamp - r.t0) * 1000);
  });
  on("Network.loadingFinished", (p) => {
    const r = reqByCdpId.get(p.requestId);
    if (r) r.bytes = p.encodedDataLength || 0;
  });
  on("Network.loadingFailed", (p) => {
    const r = reqByCdpId.get(p.requestId);
    if (r) {
      r.failed = true;
      r.error = p.errorText;
      r.canceled = !!p.canceled;
    }
  });
  on("Runtime.consoleAPICalled", (p) => {
    if (p.type === "error") consoleErrors.push(p.args.map((a) => a.value ?? a.description ?? "").join(" "));
  });
  on("Runtime.exceptionThrown", (p) => {
    pageErrors.push(p.exceptionDetails.exception?.description || p.exceptionDetails.text);
  });
  on("Log.entryAdded", (p) => {
    if (p.entry.level === "error") consoleErrors.push(`[${p.entry.source}] ${p.entry.text} ${p.entry.url || ""}`);
  });

  async function goto(url, { waitMs = 400 } = {}) {
    await send("Page.navigate", { url });
    await sleep(waitMs);
  }
  async function evaluate(code, { timeout = 240000 } = {}) {
    const r = await send("Runtime.evaluate", { expression: `(async () => { ${code} })()`, awaitPromise: true, returnByValue: true, timeout });
    if (r.result?.exceptionDetails) return { __error: r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text };
    return r.result?.result?.value;
  }
  async function screenshot(path) {
    const s = await send("Page.captureScreenshot", { format: "png" });
    writeFileSync(path, Buffer.from(s.result.data, "base64"));
  }
  async function close() {
    try {
      ws.close();
    } catch {}
    proc.kill();
  }
  return { send, on, goto, evaluate, screenshot, close, consoleErrors, pageErrors, requests, sleep };
}
