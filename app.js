// 阿宝讲上海话 —— 主程序（原生 JS，无构建）
import { scenes } from "./data/scenes.js";
import { chatTopics } from "./data/chat.js";
import { ui } from "./data/ui.js";
import { addStar, totalStars, getSettings, hasStar } from "./js/store.js";
import { speak, speakUrl, stopAll, prefetch } from "./js/player.js";
import { turnEntries } from "./js/lines.js";
import {
  recorderSupported,
  startRecording,
  stopRecording,
  blobToUrl,
  releaseMic,
} from "./js/recorder.js";
import { chatServerUrl, askLocal } from "./js/chat.js";
import { mountParent } from "./js/parent.js";

const app = document.getElementById("app");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

let runId = 0; // 每次切屏 / 重开当前关都 +1；异步回调靠它判断自己是不是过期了
let cur = null; // 当前对话会话
let micOk = recorderSupported();

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function setHTML(html) {
  app.innerHTML = html.trim();
  return app.firstElementChild;
}

function zhBlock(obj) {
  const showZh = getSettings().showZh;
  return `<div class="zh"${showZh ? "" : ' hidden style="display:none"'}>${esc(obj.zh)}</div>`;
}

/* ============================ 首页 ============================ */

function showHome() {
  runId++;
  cur = null;
  stopAll();
  releaseMic();
  const stars = totalStars();
  const screen = setHTML(`
    <div class="screen home">
      <button class="parent-gate" id="parentGate" aria-label="家长入口（长按 3 秒）" title="家长入口：长按 3 秒">⚙️</button>
      <div class="hero">
        <button class="abao" id="abaoBtn" aria-label="阿宝，点一下听阿宝讲上海话">
          <span class="abao-emoji">🧒</span>
          <span class="abao-name">阿宝</span>
        </button>
        <div class="home-bubble" id="homeBubble" aria-live="polite"></div>
      </div>
      <div class="home-actions">
        <button class="big-btn scenes" id="goScenes"><span class="ico">🎭</span><span>白相去</span><small>情景对话</small></button>
        <button class="big-btn chat" id="goChat"><span class="ico">💬</span><span>搭阿宝<br>讲闲话</span><small>随便聊聊</small></button>
      </div>
      <div class="home-stars" aria-label="已经得到 ${stars} 颗星">⭐ × ${stars}</div>
    </div>
  `);

  const abao = screen.querySelector("#abaoBtn");
  const bubble = screen.querySelector("#homeBubble");
  abao.addEventListener("click", async () => {
    const my = ++runId;
    bubble.innerHTML = `${esc(ui.homeGreeting.sh)}<small>${esc(ui.homeGreeting.zh)}</small>`;
    abao.classList.add("talking");
    await speak("abao", ui.homeGreeting.sh, ui.homeGreeting.zh);
    if (my === runId) abao.classList.remove("talking");
    else abao.classList.remove("talking");
  });

  screen.querySelector("#goScenes").addEventListener("click", () => showList("scene"));
  screen.querySelector("#goChat").addEventListener("click", () => showList("chat"));

  // 家长入口：长按 3 秒
  const gate = screen.querySelector("#parentGate");
  let holdTimer = null;
  const cancelHold = () => {
    clearTimeout(holdTimer);
    gate.classList.remove("holding");
  };
  gate.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    gate.classList.add("holding");
    holdTimer = setTimeout(() => {
      gate.classList.remove("holding");
      openParent();
    }, 2600);
  });
  gate.addEventListener("pointerup", cancelHold);
  gate.addEventListener("pointerleave", cancelHold);
  gate.addEventListener("pointercancel", cancelHold);
  gate.addEventListener("contextmenu", (e) => e.preventDefault());
}

/* ============================ 列表页 ============================ */

function showList(kind) {
  runId++;
  cur = null;
  stopAll();
  releaseMic();
  const list = kind === "scene" ? scenes : chatTopics;
  const title = kind === "scene" ? "白相去" : "搭阿宝讲闲话";
  const cards = list
    .map((item, i) => {
      const star = kind === "scene" ? (hasStar(item.id) ? "⭐" : "") : "";
      const badge = kind === "chat" ? `<span class="badge">阿宝</span>` : "";
      return `
        <button class="card" data-i="${i}" style="--card-accent:${esc(item.color)}" aria-label="${esc(item.title)}">
          ${badge}
          <span class="emoji">${esc(item.emoji)}</span>
          <span class="title">${esc(item.title)}</span>
          <span class="stars">${star}</span>
        </button>`;
    })
    .join("");

  const screen = setHTML(`
    <div class="screen list">
      <header class="topbar">
        <button class="icon-btn" id="back" aria-label="回首页">🏠</button>
        <h1>${esc(title)}</h1>
        <span style="width:60px"></span>
      </header>
      ${kind === "chat" ? `<p class="list-hint">小囡普通话、上海话混着讲侪勿要紧，阿宝只用上海话回。</p>` : ""}
      <div class="grid">${cards}</div>
    </div>
  `);
  screen.querySelector("#back").addEventListener("click", showHome);
  screen.querySelectorAll(".card").forEach((btn) => {
    const i = Number(btn.dataset.i);
    btn.addEventListener("click", () => enterItem(kind, i));
  });
}

/* ============================ 对话页 ============================ */

function enterItem(kind, idx) {
  runId++;
  stopAll();
  releaseMic();
  const list = kind === "scene" ? scenes : chatTopics;
  const item = list[idx % list.length];
  cur = {
    kind,
    list,
    idx,
    item,
    turn: 0,
    phase: "say", // say | choose | reply
    chosen: null,
    server: false,
    recState: "idle", // idle | recording | stopping | playing
    run: runId,
  };
  prefetch(turnEntries(item, 0)); // 当前这一轮的 5 句最优先
  prefetchRest(item, runId); // 后面几轮 + 结束语在后台逐句预热（和播放共用下载，不重复、不抢带宽）
  renderPlay();
  sayTurn();
}

// 后台把这一关/话题剩余台词逐句取好（每句一次、按顺序，随时可被切屏打断）
async function prefetchRest(item, run) {
  for (let t = 1; t < item.turns.length; t++) {
    if (run !== runId) return;
    await prefetch(turnEntries(item, t));
  }
  if (run !== runId) return;
  await prefetch([{ voice: "abao", sh: item.finale.sh }]);
}

function renderPlay() {
  const s = cur;
  const item = s.item;
  const pv = item.partner.voice || "adult";
  const turn = item.turns[s.turn];
  const isReply = s.phase === "reply";
  const shown = isReply ? turn.choices[s.chosen].reply : turn.say;
  const partnerSay = isReply && s.serverText ? s.serverText : shown;
  const dots = item.turns
    .map((_, i) => `<i class="${i < s.turn ? "done" : i === s.turn ? "now" : ""}"></i>`)
    .join("");
  const choiceHtml = turn.choices
    .map(
      (c, i) => `
      <button class="choice${isReply && s.chosen === i ? " chosen" : ""}" data-i="${i}" aria-label="${esc(c.sh)}">
        <span class="emoji">${esc(c.emoji)}</span>
        <span class="sh">${esc(c.sh)}</span>
        ${zhBlock(c)}
      </button>`
    )
    .join("");
  const chosen = isReply ? turn.choices[s.chosen] : null;
  const showZhCls = getSettings().showZh ? "" : " hide-zh";

  const screen0 = setHTML(`
    <div class="screen play${showZhCls}" style="--accent:${esc(item.color)}; --card-accent:${esc(item.color)}">
      <header class="topbar">
        <button class="icon-btn" id="homeBtn" aria-label="回首页">🏠</button>
        <div class="progress" aria-hidden="true">${dots}</div>
        <button class="icon-btn" id="replayBtn" aria-label="再听一遍">🔊</button>
      </header>
      <div class="stage">
        <div class="partner" id="partner">
          <div class="avatar" aria-hidden="true">${esc(item.partner.emoji)}</div>
          <div class="bubble" id="partnerBubble" aria-live="polite">
            <div class="sh">${esc(partnerSay.sh)}</div>
            ${zhBlock(partnerSay)}
          </div>
        </div>
        <div class="say-actions">
          ${
            s.phase === "choose" && micOk
              ? `<button class="pill mic" id="micBtn" aria-label="跟阿宝念，录下自己的声音">🎤 跟阿宝念</button>`
              : ""
          }
        </div>
        <div class="child-line" id="childLine" ${isReply ? "" : "hidden"}>
          <div class="bubble" aria-live="polite">
            <div class="sh">${chosen ? esc(chosen.sh) : ""}</div>
            ${chosen ? zhBlock(chosen) : ""}
          </div>
          <div class="avatar" aria-hidden="true">👧</div>
        </div>
      </div>
      <div class="choices${s.phase === "choose" && s.recState === "idle" ? "" : " locked"}" id="choices">${choiceHtml}</div>
    </div>
  `);

  const $ = (sel) => screen0.querySelector(sel);
  $("#homeBtn").addEventListener("click", showHome);

  $("#replayBtn").addEventListener("click", () => {
    if (!cur || cur.phase !== "choose" || cur.recState !== "idle") return;
    setTalking(true);
    speak(pv, turn.say.sh, turn.say.zh).then(() => {
      if (cur && cur.phase === "choose") setTalking(false);
    });
  });

  if ($("#choices") && s.phase === "choose") {
    screen0.querySelectorAll(".choice").forEach((btn) => {
      btn.addEventListener("click", () => choose(Number(btn.dataset.i)));
    });
  }

  // 跟读录音
  const mic = $("#micBtn");
  if (mic) bindMic(mic, screen0);
}

function setTalking(on) {
  const p = app.querySelector(".partner");
  if (p) p.classList.toggle("talking", !!on);
}

async function sayTurn() {
  const run = cur.run;
  cur.phase = "say";
  cur.chosen = null;
  cur.serverText = null;
  cur.server = false;
  renderPlay();
  const turn = cur.item.turns[cur.turn];
  const pv = cur.item.partner.voice || "adult";
  setTalking(true);
  const r = await speak(pv, turn.say.sh, turn.say.zh);
  if (run !== runId || !cur) return;
  setTalking(false);
  if (cur.phase !== "say") return;
  cur.phase = "choose";
  renderPlay();
  // 孩子正在想/录音的时候，后台把下一轮用到的那几句先取好
  prefetch(turnEntries(cur.item, cur.turn + 1));
}

function bindMic(mic, screen) {
  const choicesEl = screen.querySelector("#choices");

  const paint = () => {
    if (!cur) return;
    const st = cur.recState;
    mic.className = "pill mic" + (st === "recording" ? " recording" : st === "playing" ? " playing-back" : "");
    mic.textContent = st === "recording" ? "⏹ 好唻" : st === "playing" ? "🔁 听听侬讲个" : "🎤 跟阿宝念";
    if (choicesEl) choicesEl.classList.toggle("locked", st !== "idle" || cur.phase !== "choose");
  };

  const endRec = async () => {
    if (!cur || cur.recState !== "recording") return;
    const run = cur.run;
    cur.recState = "stopping";
    const blob = await stopRecording();
    if (run !== runId || !cur) return;
    if (!blob) {
      cur.recState = "idle";
      paint();
      return;
    }
    const url = blobToUrl(blob);
    cur.recState = "playing";
    paint();
    await speakUrl(url);
    if (run !== runId || !cur) return;
    if (cur.recState === "playing") {
      cur.recState = "idle";
      paint();
    }
  };

  mic.addEventListener("click", async () => {
    if (!cur) return;
    if (cur.recState === "recording") {
      endRec();
      return;
    }
    if (cur.recState !== "idle") return;
    stopAll();
    setTalking(false);
    try {
      cur.recState = "recording";
      paint();
      const run = cur.run;
      await startRecording(() => {
        if (run === runId) endRec();
      });
      if (run !== runId || !cur) {
        await stopRecording();
      } else if (cur.recState !== "recording") {
        // 权限回来之前已经切走
        await stopRecording();
      }
    } catch (e) {
      // 没有麦克风 / 拒绝权限 → 本次会话不再显示跟读按钮
      micOk = false;
      if (cur) {
        cur.recState = "idle";
        if (mic.isConnected) mic.remove();
        else renderPlay();
      }
    }
  });
}

async function choose(i) {
  if (!cur || cur.phase !== "choose" || cur.recState !== "idle") return;
  const run = cur.run;
  const s = cur;
  const item = s.item;
  const pv = item.partner.voice || "adult";
  const turn = item.turns[s.turn];
  const c = turn.choices[i];

  s.phase = "reply";
  s.chosen = i;
  s.server = false;
  s.serverText = null;
  renderPlay();
  setTalking(true);
  let r = await speak("child", c.sh, c.zh);
  if (run !== runId || !cur) return;
  setTalking(false);
  if (run !== runId || !cur) return;

  // 可选「阿宝随便聊」：话题 + 孩子这句 → 家里电脑上的本地大模型
  let replySh = c.reply.sh;
  let replyZh = c.reply.zh;
  let replyAudio = "";
  const base = s.kind === "chat" ? chatServerUrl(getSettings()) : "";
  if (base) {
    setTalking(true);
    const dyn = await askLocal(base, { topic: item.title, child: c.sh, turns: s.turn + 1 });
    if (run !== runId || !cur) return;
    if (dyn) {
      replySh = dyn.sh;
      replyZh = dyn.zh || c.reply.zh;
      replyAudio = dyn.audio || "";
      s.server = true;
      s.serverText = { sh: replySh, zh: replyZh };
      // 只换气泡文字，不动别的
      const b = app.querySelector("#partnerBubble");
      if (b) {
        const showZh = getSettings().showZh;
        b.innerHTML = `<div class="sh">${esc(replySh)}</div><div class="zh"${showZh ? "" : ' style="display:none"'}>${esc(replyZh)}</div>`;
      }
    }
  }

  setTalking(true);
  if (replyAudio) {
    r = await speakUrl(replyAudio);
    if (run !== runId || !cur) return;
    if (!r.ended && run === runId && cur) r = await speak(pv, replySh, replyZh);
  } else {
    r = await speak(pv, replySh, replyZh);
  }
  if (run !== runId || !cur) return;
  setTalking(false);
  if (run !== runId || !cur) return;

  await wait(600);
  if (run !== runId || !cur) return;
  s.turn++;
  if (s.turn < item.turns.length) {
    sayTurn();
  } else {
    finishItem();
  }
}

/* ============================ 过关页 ============================ */

function finishItem() {
  const s = cur;
  const run0 = s.run;
  const item = s.item;
  const kind = s.kind;
  const idx = s.idx;
  stopAll();
  if (kind === "scene") addStar(item.id);
  cur = null;
  const my = ++runId;
  const praise = ui.praise[Math.floor(Math.random() * ui.praise.length)];
  const next = (idx + 1) % s.list.length;
  const showZh = getSettings().showZh;

  const screen = setHTML(`
    <div class="screen done${showZh ? "" : " hide-zh"}" style="--accent:${esc(item.color)}; --card-accent:${esc(item.color)}">
      <div class="done-top">
        <div class="star-big" aria-hidden="true">⭐</div>
        <div class="done-title">${kind === "scene" ? "过关啦！" : "讲好啦！"}</div>
        <div class="bubble" aria-live="polite">
          <div class="sh">${esc(item.finale.sh)}</div>
          ${zhBlock(item.finale)}
        </div>
        <div class="praise" id="praise" aria-live="polite"></div>
      </div>
      <div class="done-actions">
        <button class="btn" id="againBtn">🔁 再来一遍</button>
        ${
          kind === "scene"
            ? `<button class="btn primary" id="nextBtn">➡️ 下一关</button>`
            : `<button class="btn green" id="nextBtn">💬 换个话题</button>`
        }
        <button class="btn" id="homeBtn" aria-label="回首页">🏠</button>
      </div>
    </div>
  `);

  screen.querySelector("#againBtn").addEventListener("click", () => enterItem(kind, idx));
  screen.querySelector("#nextBtn").addEventListener("click", () => {
    if (kind === "scene") enterItem("scene", next);
    else showList("chat");
  });
  screen.querySelector("#homeBtn").addEventListener("click", showHome);

  (async () => {
    await speak("abao", item.finale.sh, item.finale.zh);
    if (my !== runId) return;
    const p = screen.querySelector("#praise");
    if (p) p.textContent = `${praise.emoji || "🌟"} ${praise.sh}`;
    await wait(250);
    if (my !== runId) return;
    await speak("abao", praise.sh, praise.zh);
  })();
}

/* ============================ 家长角落 ============================ */

function openParent() {
  runId++;
  cur = null;
  stopAll();
  releaseMic();
  const screen = setHTML(`<div class="screen parent" id="parentScreen"></div>`);
  mountParent(screen, {
    onBack: showHome,
    speak,
  });
}

/* ============================ 启动 ============================ */

showHome();
window.__SHX_BOOTED__ = true;
{
  const bootErr = document.getElementById("boot-error");
  if (bootErr) bootErr.remove();
}

// 切到后台时把声音停掉
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    stopAll();
    setTalking(false);
  }
});

// PWA：注册 Service Worker（仅安全上下文）
if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1")) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  });
}