#!/usr/bin/env node
// 全量点按测试：用 headless Chrome（手机视口）把 6 关情景 + 5 个聊天话题全部从头玩到过关，
// 再进「家长角落」看台词表/语音覆盖，并统计所有网络请求（失败/4xx 的一律报出来）。
// 用法：
//   node scripts/e2e_full.mjs --base http://127.0.0.1:8000
//   node scripts/e2e_full.mjs --base https://cjl-git1.github.io/shanghainese-pwa/     （线上弱网，可只测 --only greet）
//   --only greet,market   只测指定 id；--shot out.png 结束时截图

import { launch, sleep } from "./lib/cdp.mjs";
import { scenes } from "../data/scenes.js";
import { chatTopics } from "../data/chat.js";

const argv = process.argv.slice(2);
const argVal = (name, dflt) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt;
};
const BASE = argVal("--base", "http://127.0.0.1:8000");
const only = argVal("--only", "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const shot = argVal("--shot", "");
const itemTimeout = Number(argVal("--item-timeout", "120000"));
const kbps = Number(argVal("--kbps", "0")); // >0 时用 CDP 模拟手机弱网（下载/上传都限速到这个 KB/s）

const sceneIds = scenes.map((s) => s.id).filter((id) => !only.length || only.includes(id));
const chatIds = chatTopics.map((s) => s.id).filter((id) => !only.length || only.includes(id));
const totalTurns = (list, ids) =>
  list.filter((s) => ids.includes(s.id)).reduce((a, s) => a + s.turns.reduce((b, t) => b + t.choices.length, 0), 0);

const browser = await launch({ width: 390, height: 844 });
const { goto, evaluate, requests, consoleErrors, pageErrors, close } = browser;

console.log(`打开 ${BASE} ...` + (kbps > 0 ? `（模拟弱网 ${kbps} KB/s）` : ""));
if (kbps > 0) {
  await browser.send("Network.emulateNetworkConditions", {
    offline: false,
    latency: 150,
    downloadThroughput: Math.round((kbps * 1024) / 8),
    uploadThroughput: Math.round((kbps * 1024) / 8),
  });
}
await goto(BASE, { waitMs: 500 });
const ready = await evaluate(`
  for (let i = 0; i < 80; i++) {
    if (document.querySelector("#goScenes")) return "ready";
    await new Promise(r => setTimeout(r, 300));
  }
  return "not-ready: " + (document.querySelector("#boot-error") ? "boot-error overlay" : document.querySelector("#app")?.innerHTML.slice(0, 100));
`);
console.log("启动状态：", ready);
if (ready !== "ready") {
  await close();
  process.exit(1);
}

const inPage = `
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const q = (s) => document.querySelector(s);
const log = [];
try {
  localStorage.clear();
  const starsBeforeObj = {};
  const mark = document.createElement("style");
  mark.textContent = "*{animation:none!important;transition:none!important}";
  document.head.appendChild(mark); // 动画关掉，省 CPU、也更稳

  async function playOne(kind, i, title, nTurns) {
    const t0 = Date.now();
    let turns = 0, picked = 0;
    while (Date.now() - t0 < ${itemTimeout}) {
      if (q(".screen.done")) break;
      const ch = q(".choices");
      if (ch && !ch.classList.contains("locked")) {
        const cs = [...document.querySelectorAll(".choice")];
        if (cs.length !== 2) { log.push("ERR " + kind + ":" + title + " 选项数=" + cs.length); break; }
        const pick = turns % 2; // 轮流点左右两边
        cs[pick].click();
        picked++;
        turns++;
        await sleep(150);
      }
      await sleep(120);
    }
    if (!q(".screen.done")) { log.push("FAIL " + kind + ":" + title + " 没到过关页（已点 " + picked + " 次）"); return false; }
    const doneText = q(".screen.done .bubble .sh")?.textContent || "";
    if (picked !== nTurns) log.push("WARN " + kind + ":" + title + " 点了 " + picked + " 次，预期 " + nTurns);
    log.push("OK " + kind + ":" + title + " | " + picked + " 轮 | " + ((Date.now() - t0) / 1000).toFixed(1) + "s | 结束语: " + doneText.slice(0, 16));
    return true;
  }

  const scenePlan = ${JSON.stringify(scenes.map((s, i) => ({ i, id: s.id, title: s.title, turns: s.turns.length })).filter((p) => !only.length || only.includes(p.id)))};
  const chatPlan = ${JSON.stringify(chatTopics.map((s, i) => ({ i, id: s.id, title: s.title, turns: s.turns.length })).filter((p) => !only.length || only.includes(p.id)))};
  async function goHome() {
    for (let k = 0; k < 4 && !q(".screen.home"); k++) {
      const b = q("#homeBtn") || q("#back") || q("#pBack");
      if (!b) break;
      b.click();
      await sleep(320);
    }
  }

  // ---------- 情景闯关 ----------
  let sceneOk = 0;
  for (const p of scenePlan) {
    await goHome();
    q("#goScenes").click(); await sleep(350);
    const cards = [...document.querySelectorAll(".card")];
    if (cards.length !== 6) { log.push("ERR 闯关卡数=" + cards.length); break; }
    const title = cards[p.i].querySelector(".title").textContent;
    cards[p.i].click();
    const ok = await playOne("scene", p.i, title, p.turns);
    if (!ok) break;
    sceneOk++;
  }
  await goHome();
  const starsAfter = Object.keys(JSON.parse(localStorage.getItem("shx.v1") || "{}").stars || {}).length;
  log.push("星星：现在 " + starsAfter + " 颗（预期 " + sceneOk + "）");

  // ---------- 聊天话题 ----------
  let chatOk = 0;
  for (const p of chatPlan) {
    await goHome();
    q("#goChat").click(); await sleep(350);
    if (p === chatPlan[0]) {
      const note = q(".list-hint") ? q(".list-hint").textContent : "(无聊天提示语)";
      log.push("聊天提示：" + note);
    }
    const cards = [...document.querySelectorAll(".card")];
    if (cards.length !== 5) { log.push("ERR 聊天话题数=" + cards.length); break; }
    const title = cards[p.i].querySelector(".title").textContent;
    cards[p.i].click();
    const ok = await playOne("chat", p.i, title, p.turns);
    if (!ok) break;
    chatOk++;
  }
  await goHome();

  // ---------- 家长角落 ----------
  const gate = q("#parentGate");
  gate.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  await sleep(2900);
  gate.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
  await sleep(300);
  if (!q("#parentScreen")) log.push("ERR 家长入口没打开");
  else {
    const rows = document.querySelectorAll(".script-row").length;
    log.push("家长角落：台词行 " + rows);
    q('[data-tab="voice"]').click(); await sleep(500);
    const cov = [...document.querySelectorAll("#pBody .panel p")].map(p => p.textContent).find(t => t.includes("覆盖")) || "";
    log.push("语音覆盖：" + cov.replace(/\\s+/g, " ").slice(0, 90));
    q('[data-tab="settings"]').click(); await sleep(200);
    log.push("设置面板数：" + document.querySelectorAll("#pBody .panel").length);
  }
  window.__E2E = { sceneOk, chatOk, log };
} catch (e) { window.__E2E = { sceneOk: 0, chatOk: 0, log: log.concat(["EXC " + e.message]) }; }
return JSON.stringify(window.__E2E);
`;

console.log(`开始全量点按：${sceneIds.length} 关 + ${chatIds.length} 个话题（预计 ${totalTurns(scenes, sceneIds) + totalTurns(chatTopics, chatIds)} 次点选）...`);
const t0 = Date.now();
const raw = await evaluate(inPage, { timeout: Math.max(600000, (sceneIds.length + chatIds.length) * itemTimeout + 120000) });
const res = typeof raw === "string" ? JSON.parse(raw) : { sceneOk: 0, chatOk: 0, log: ["EXC " + JSON.stringify(raw)] };
for (const line of res.log) console.log("  " + line);

// 等所有在途请求结束（最多 15 秒）：切屏时被主动中断的预取请求（canceled）属正常，不算失败
{
  const tWait = Date.now();
  while (Date.now() - tWait < 15000) {
    const pending = requests.filter((r) => !r.status && !r.failed);
    if (!pending.length) break;
    await sleep(500);
  }
  const stillPending = requests.filter((r) => !r.status && !r.failed);
  if (stillPending.length) console.log(`注意：还有 ${stillPending.length} 个请求没有结束（记为失败）：` + stillPending.slice(0, 5).map((r) => r.url.split("/").pop()).join(", "));
  for (const r of stillPending) {
    r.failed = true;
    r.error = "timeout(no response)";
  }
}
const canceled = requests.filter((r) => r.canceled && !r.status).length;
if (canceled) console.log(`说明：${canceled} 个请求在拿到响应前被页面主动中断（切屏时取消的后台预取），不计入失败`);
if (shot) await browser.screenshot(shot);

// ---------- 网络与报错统计 ----------
await sleep(300);
const bad = requests.filter((r) => (r.failed && !r.canceled) || (r.status && !r.ok && !r.canceled));
const audioReqs = requests.filter((r) => /\/audio\/(mp3|vits|cosy|mp3-cosy)\//.test(r.url));
const failedAudio = audioReqs.filter((r) => r.failed || !r.ok);
const audioFromSw = audioReqs.filter((r) => r.status === 200 && r.bytes === 0).length;
console.log(`\n网络：共 ${requests.length} 个请求，失败/4xx ${bad.length} 个；音频请求 ${audioReqs.length} 个（失败 ${failedAudio.length}，缓存命中/无网络流量 ${audioFromSw}）`);
for (const r of bad.slice(0, 20)) console.log(`  ✗ ${r.status || "ERR"} ${r.url} ${r.error || ""}`);
const shell = requests.filter((r) => !/\/audio\/(mp3|vits|cosy|mp3-cosy)\//.test(r.url));
console.log(`首屏/外壳请求：${shell.length} 个 → ` + shell.map((r) => `${r.url.split("/").pop() || "/"}:${r.status}${r.fromCache ? "(cache)" : ""}`).join(", "));
if (consoleErrors.length) console.log(`\n控制台报错 ${consoleErrors.length} 条：\n  ` + consoleErrors.slice(0, 15).join("\n  "));
if (pageErrors.length) console.log(`\n未捕获异常 ${pageErrors.length} 条：\n  ` + pageErrors.slice(0, 15).join("\n  "));

const expectScenes = sceneIds.length;
const expectChats = chatIds.length;
const pass = res.sceneOk === expectScenes && res.chatOk === expectChats && bad.length === 0 && pageErrors.length === 0;
console.log(`\n结果：闯关 ${res.sceneOk}/${expectScenes}，话题 ${res.chatOk}/${expectChats}，网络失败 ${bad.length}，页面异常 ${pageErrors.length}，用时 ${((Date.now() - t0) / 1000).toFixed(0)}s → ${pass ? "通过 ✓" : "未通过 ✗"}`);
await close();
process.exit(pass ? 0 : 1);
