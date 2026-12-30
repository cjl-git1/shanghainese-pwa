/* 阿宝讲上海话 —— 由 scripts/build_web.mjs 从源码自动打包，请勿直接修改；改源码后重跑 npm run build */
(function () {
"use strict";
const __mods = {};
const __cache = {};
function __require(id) {
  if (__cache[id]) return __cache[id];
  const exp = {};
  __cache[id] = exp;
  if (!__mods[id]) throw new Error("missing module " + id);
  __mods[id](exp, __require);
  return exp;
}
__mods["js/keys.js"] = function (__exports, __require) {
// 台词 → 音频文件名的稳定哈希（浏览器与 Node / Python 三端一致）
// FNV-1a 32 位，输入为 UTF-8 字节的 `${voice}|${text}`，输出 8 位十六进制。

const encoder = new TextEncoder();

function fnv1a(str) {
  const bytes = encoder.encode(str);
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i];
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

function lineKey(voice, text) {
  return fnv1a(`${voice}|${text}`);
}
__exports["fnv1a"] = fnv1a;
__exports["lineKey"] = lineKey;
};

__mods["js/store.js"] = function (__exports, __require) {
// 本地存储：进度⭐ 与设置（只存在这台设备上，不上传）

const KEY = "shx.v1";

const DEFAULTS = {
  stars: {}, // { sceneId: 1 }
  settings: {
    voice: "cosy", // cosy（CosyVoice2-Wu，默认）| vits（备用）
    voiceTouched: false, // 家长手动切过音色后不再自动跟随默认值
    showZh: true,
    chatServer: "",
    chatEnabled: false,
  },
};

function read() {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || "null");
    if (raw && typeof raw === "object") {
      const settings = { ...DEFAULTS.settings, ...(raw.settings || {}) };
      // 老版本默认是 vits；家长没手动切换过的话，自动升级到新的默认 CosyVoice
      if (!settings.voiceTouched) settings.voice = DEFAULTS.settings.voice;
      return { stars: { ...(raw.stars || {}) }, settings };
    }
  } catch (e) {
    /* 损坏就重置 */
  }
  return { stars: {}, settings: { ...DEFAULTS.settings } };
}

function write(state) {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch (e) {
    /* 隐私模式下写不进去也不影响使用 */
  }
}

function getState() {
  return read();
}

function getSettings() {
  return read().settings;
}

function setSetting(key, value) {
  const s = read();
  s.settings[key] = value;
  write(s);
  return s.settings;
}

function hasStar(id) {
  return !!read().stars[id];
}

function totalStars() {
  return Object.values(read().stars).reduce((a, b) => a + (b ? 1 : 0), 0);
}

function addStar(id) {
  const s = read();
  s.stars[id] = 1;
  write(s);
  return totalStars();
}

function resetProgress() {
  const s = read();
  s.stars = {};
  write(s);
}

__exports["getState"] = getState;
__exports["getSettings"] = getSettings;
__exports["setSetting"] = setSetting;
__exports["hasStar"] = hasStar;
__exports["totalStars"] = totalStars;
__exports["addStar"] = addStar;
__exports["resetProgress"] = resetProgress;
};

__mods["js/player.js"] = function (__exports, __require) {
// 统一播放：本地预生成音频（manifest）→ 浏览器语音兜底（普通话）
// 所有台词的音频文件名 = lineKey(voice, sh)，预生成脚本按同一规则写 audio/manifest.json。
//
// 播放策略（弱网优化）：
//  1) 每句音频只用一个 fetch 取一次，取完整成 Blob 再交给 <audio> 播（blob URL 不会播一半卡住）；
//  2) 预取和播放共用同一份进行中的请求（fetchClip），不会重复下载、不会互相抢带宽；
//  3) 取音频超过 10 秒没拿到 → 这句立刻改用浏览器普通话语音，绝不让流程卡住或没声音。

const { lineKey } = __require("js/keys.js");
const { getSettings } = __require("js/store.js");

const FETCH_TIMEOUT_MS = 10000;
const PLAY_TIMEOUT_MS = 10000;

let manifest = null;
let manifestPromise = null;
const audio = new Audio();
audio.preload = "auto";
let token = 0;

// absUrl -> { promise, ok, blobUrl }（同一句只下载一次；blob 整个会话保留，回听秒开）
const clipCache = new Map();

// 浏览器语音兜底状态
let voicesReady = null;
function loadVoices() {
  if (!("speechSynthesis" in window)) return Promise.resolve([]);
  const list = speechSynthesis.getVoices();
  if (list.length) return Promise.resolve(list);
  if (!voicesReady) {
    voicesReady = new Promise((resolve) => {
      let done = false;
      const fin = () => {
        if (done) return;
        done = true;
        resolve(speechSynthesis.getVoices());
      };
      speechSynthesis.addEventListener("voiceschanged", fin, { once: true });
      setTimeout(fin, 800);
    });
  }
  return voicesReady;
}

async function loadManifest() {
  if (manifest) return manifest;
  // 单文件版（阿宝讲上海话.html）：音频清单直接内嵌，双击打开也能用
  if (typeof window !== "undefined" && window.__SHX_MANIFEST__) {
    manifest = window.__SHX_MANIFEST__;
    return manifest;
  }
  if (!manifestPromise) {
    manifestPromise = fetch("audio/manifest.json", { cache: "no-cache" })
      .then((r) => (r.ok ? r.json() : {}))
      .catch(() => ({}))
      .then((m) => {
        manifest = m || {};
        return manifest;
      });
  }
  return manifestPromise;
}

function provider() {
  return getSettings().voice === "cosy" ? "cosy" : "vits";
}

/** 某句在当前设置下有没有本地音频；返回相对路径或 null（所选音色缺失时先用另一套顶上） */
async function clipUrl(voice, sh) {
  const m = await loadManifest();
  const key = lineKey(voice, sh.trim());
  const entry = m[key];
  if (!entry) return null;
  const p = provider();
  const other = p === "cosy" ? "vits" : "cosy";
  return entry[p] || entry[other] || null;
}

/** 下载（或复用进行中的下载 / 已下载好的）某句音频，返回 { promise, ok, blobUrl } */
function fetchClip(absUrl) {
  const old = clipCache.get(absUrl);
  if (old) return old;
  const rec = { ok: false, blobUrl: "", promise: null };
  rec.promise = new Promise((resolve) => {
    let done = false;
    const fin = (ok) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      rec.ok = ok;
      if (!ok) clipCache.delete(absUrl); // 失败了允许之后重试
      resolve(ok);
    };
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      try {
        ctrl.abort();
      } catch (e) {}
      fin(false);
    }, FETCH_TIMEOUT_MS);
    fetch(absUrl, { signal: ctrl.signal, cache: "force-cache" })
      .then((r) => {
        if (!r.ok) throw new Error("HTTP " + r.status);
        return r.blob();
      })
      .then((blob) => {
        if (!blob || blob.size < 200) throw new Error("empty");
        rec.blobUrl = URL.createObjectURL(blob);
        fin(true);
      })
      .catch(() => fin(false));
  });
  clipCache.set(absUrl, rec);
  return rec;
}

// 播放一个已经在本地的 URL（blob: / data:）或远端 URL，返回 { ended, interrupted }
function playUrl(url) {
  const my = ++token;
  stopSpeaking();
  return new Promise((resolve) => {
    let finished = false;
    const hard = setTimeout(() => fin(false), PLAY_TIMEOUT_MS);
    const fin = (ended) => {
      if (finished) return;
      finished = true;
      clearTimeout(hard);
      audio.onended = null;
      audio.onerror = null;
      audio.onloadedmetadata = null;
      resolve({ ended, interrupted: my !== token });
    };
    audio.onended = () => fin(true);
    audio.onerror = () => fin(false);
    audio.src = url;
    audio.currentTime = 0;
    const p = audio.play();
    if (p && p.catch) p.catch(() => fin(false));
    // 万一 onended 不触发（部分 iOS 后台情况），按已知时长结束
    audio.onloadedmetadata = () => {
      const dur = isFinite(audio.duration) ? audio.duration : 0;
      if (dur > 0) setTimeout(() => { if (my === token) fin(true); }, dur * 1000 + 1500);
    };
  });
}

function stopSpeaking() {
  try {
    if ("speechSynthesis" in window) speechSynthesis.cancel();
  } catch (e) {}
}

function browserSpeak(text) {
  const my = ++token;
  if (!("speechSynthesis" in window) || !text) return Promise.resolve({ ended: false, fallback: true });
  stopSpeaking();
  try {
    audio.pause();
  } catch (e) {}
  return loadVoices().then((voices) => {
    if (my !== token) return { ended: false, fallback: true };
    const u = new SpeechSynthesisUtterance(text);
    u.lang = "zh-CN";
    const zh = voices.filter((v) => /^zh|cmn|Chinese/i.test(v.lang + " " + v.name));
    const prefer = zh.find((v) => /Xiaoxiao|Xiaoyi|Tingting|婷婷|晓晓/i.test(v.name)) || zh[0];
    if (prefer) u.voice = prefer;
    u.rate = 0.95;
    u.pitch = 1.1;
    return new Promise((resolve) => {
      let done = false;
      const fin = (ended) => {
        if (done) return;
        done = true;
        resolve({ ended, fallback: true });
      };
      u.onend = () => fin(true);
      u.onerror = () => fin(false);
      // 没有 onend 时的保险（按字数估时长）
      setTimeout(() => fin(true), Math.min(9000, 1200 + text.length * 240));
      try {
        speechSynthesis.speak(u);
      } catch (e) {
        fin(false);
      }
    });
  });
}

/**
 * 说一句台词。
 * @param {string} voice  adult | abao | child
 * @param {string} sh  上海话（决定音频文件）
 * @param {string} zh  普通话（本地音频拿不到时用浏览器语音读它）
 * @returns {Promise<{ended:boolean, fallback:boolean}>}
 */
async function speak(voice, sh, zh) {
  const url = await clipUrl(voice, sh);
  if (url) {
    let playable = "";
    if (url.startsWith("data:")) {
      playable = url; // 单文件版内嵌音频
    } else {
      const rec = fetchClip(new URL(url, location.href).href);
      const ok = await rec.promise;
      if (ok && rec.blobUrl) playable = rec.blobUrl;
    }
    if (playable) {
      const res = await playUrl(playable);
      if (res.ended) return { ended: true, fallback: false };
      if (res.interrupted) return { ended: false, fallback: false }; // 被切屏/新播放打断，不补读
    }
  }
  // 没有本地音频 / 下载超时 / 播放失败 → 这句用浏览器普通话顶上，保证有声音、不卡流程
  return browserSpeak(zh || sh);
}

/** 播放任意 URL（跟读录音 blob / 可选「随便聊」服务端返回的音频） */
function speakUrl(url) {
  return playUrl(new URL(url, location.href).href);
}

function stop() {
  token++;
  try {
    audio.pause();
    audio.currentTime = 0;
  } catch (e) {}
  loadVoices(); // 预热
  stopSpeaking();
}

/** 从当前屏幕切走时调用：打断一切声音 */
function stopAll() {
  stop();
}

/**
 * 逐句顺序预取（同一时间只有一个下载；和播放共用 fetchClip，不会重复取）。
 * 单个失败直接跳过，绝不抛错。data: 开头的（单文件版）不用取。
 */
async function prefetch(entries) {
  for (const { voice, sh } of entries) {
    try {
      const url = await clipUrl(voice, sh);
      if (!url || url.startsWith("data:")) continue;
      const rec = fetchClip(new URL(url, location.href).href);
      await rec.promise;
    } catch (e) {
      /* 预取失败无所谓，真到播的时候还会再取一次（或走兜底） */
    }
  }
}

__exports["loadManifest"] = loadManifest;
__exports["provider"] = provider;
__exports["clipUrl"] = clipUrl;
__exports["speak"] = speak;
__exports["speakUrl"] = speakUrl;
__exports["stop"] = stop;
__exports["stopAll"] = stopAll;
__exports["prefetch"] = prefetch;
};

__mods["js/recorder.js"] = function (__exports, __require) {
// 跟读录音：纯 MediaRecorder，不识别、不打分，只录下来回放给孩子自己听。
// 麦克风不可用（非 HTTPS / 无权限 / 被拒）时静默降级，界面隐藏跟读按钮。

let mediaRecorder = null;
let chunks = [];
let stream = null;
let activeBlobUrl = null;

function recorderSupported() {
  return !!(
    typeof navigator !== "undefined" &&
    navigator.mediaDevices &&
    navigator.mediaDevices.getUserMedia &&
    typeof window !== "undefined" &&
    window.MediaRecorder &&
    window.isSecureContext
  );
}

function pickMime() {
  const cands = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"];
  for (const c of cands) {
    if (window.MediaRecorder.isTypeSupported && window.MediaRecorder.isTypeSupported(c)) return c;
  }
  return "";
}

async function ensureStream() {
  if (stream && stream.active) return stream;
  stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true },
  });
  return stream;
}

/** 开始录音；返回 Promise（获得权限后 resolve）。最长 maxMs 毫秒自动停止。 */
async function startRecording(onAutoStop) {
  if (!recorderSupported()) throw new Error("unsupported");
  const s = await ensureStream();
  chunks = [];
  const mime = pickMime();
  mediaRecorder = mime ? new MediaRecorder(s, { mimeType: mime }) : new MediaRecorder(s);
  mediaRecorder.ondataavailable = (e) => {
    if (e.data && e.data.size) chunks.push(e.data);
  };
  mediaRecorder.start();
  const timer = setTimeout(() => {
    if (onAutoStop) {
      // 交给调用方 stopRecording() 来停：这样它还能拿到最后一块数据
      onAutoStop();
    } else if (mediaRecorder && mediaRecorder.state === "recording") {
      try {
        mediaRecorder.stop();
      } catch (e) {}
    }
  }, 5000);
  mediaRecorder._timer = timer;
}

/** 停止录音，返回 Blob（没有录到返回 null） */
function stopRecording() {
  return new Promise((resolve) => {
    const mr = mediaRecorder;
    if (!mr || mr.state !== "recording") {
      resolve(null);
      return;
    }
    clearTimeout(mr._timer);
    mr.onstop = () => {
      const blob = chunks.length ? new Blob(chunks, { type: mr.mimeType || "audio/webm" }) : null;
      chunks = [];
      resolve(blob);
    };
    try {
      mr.stop();
    } catch (e) {
      resolve(null);
    }
  });
}

function isRecording() {
  return !!(mediaRecorder && mediaRecorder.state === "recording");
}

/** 把录音 Blob 做成可播放 URL（旧的自动回收） */
function blobToUrl(blob) {
  if (activeBlobUrl) URL.revokeObjectURL(activeBlobUrl);
  activeBlobUrl = URL.createObjectURL(blob);
  return activeBlobUrl;
}

function releaseMic() {
  if (stream) {
    stream.getTracks().forEach((t) => t.stop());
    stream = null;
  }
}

__exports["recorderSupported"] = recorderSupported;
__exports["startRecording"] = startRecording;
__exports["stopRecording"] = stopRecording;
__exports["isRecording"] = isRecording;
__exports["blobToUrl"] = blobToUrl;
__exports["releaseMic"] = releaseMic;
};

__mods["js/chat.js"] = function (__exports, __require) {
// 可选「阿宝随便聊」：把孩子的选择发给家里电脑上的本地服务（local_server/server.py），
// 由本地大模型生成一句短上海话 + 本机 VITS 合成音频后返回。连不上就返回 null，调用方落回话题树预设回复。

const TIMEOUT_MS = 4500;

function normalizeBase(url) {
  let u = (url || "").trim();
  if (!u) return "";
  if (!/^https?:\/\//i.test(u)) u = "http://" + u;
  return u.replace(/\/+$/, "");
}

function chatServerUrl(settings) {
  if (!settings || !settings.chatEnabled) return "";
  return normalizeBase(settings.chatServer);
}

/** 测试本地服务是否在线；返回 {ok, llm, tts} 或 {ok:false} */
async function pingServer(base) {
  const b = normalizeBase(base);
  if (!b) return { ok: false };
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 2500);
    const r = await fetch(b + "/health", { signal: ctrl.signal });
    clearTimeout(timer);
    if (!r.ok) return { ok: false };
    const j = await r.json().catch(() => ({}));
    return { ok: true, ...j };
  } catch (e) {
    return { ok: false };
  }
}

/**
 * 问本地服务要一句回复。
 * @returns {Promise<{sh:string, zh:string, audio?:string}|null>}
 */
async function askLocal(base, { topic, child, turns }) {
  const b = normalizeBase(base);
  if (!b) return null;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const r = await fetch(b + "/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ topic, child, turns }),
      signal: ctrl.signal,
    });
    clearTimeout(timer);
    if (!r.ok) return null;
    const j = await r.json();
    if (!j || typeof j.sh !== "string" || !j.sh.trim()) return null;
    return {
      sh: j.sh.trim(),
      zh: typeof j.zh === "string" ? j.zh.trim() : "",
      audio: typeof j.audio === "string" && j.audio ? new URL(j.audio, b + "/").href : "",
    };
  } catch (e) {
    clearTimeout(timer);
    return null;
  }
}
__exports["chatServerUrl"] = chatServerUrl;
__exports["pingServer"] = pingServer;
__exports["askLocal"] = askLocal;
};

__mods["js/lines.js"] = function (__exports, __require) {
// 收集全部台词（与 scripts/check_content.mjs 的口径一致），供预览 / 预取 / 覆盖率统计用
const { lineKey } = __require("js/keys.js");

function collectLines({ scenes, chatTopics, ui }) {
  const map = new Map();
  const add = (voice, obj) => {
    if (!obj || !obj.sh) return;
    const sh = obj.sh.trim();
    const key = lineKey(voice, sh);
    if (!map.has(key)) map.set(key, { key, voice, sh, zh: (obj.zh || "").trim() });
  };
  const dialog = (list) => {
    for (const item of list) {
      const pv = item.partner.voice || "adult";
      for (const turn of item.turns) {
        add(pv, turn.say);
        for (const c of turn.choices) {
          add("child", c);
          add(pv, c.reply);
        }
      }
      add("abao", item.finale);
    }
  };
  dialog(scenes);
  dialog(chatTopics);
  for (const val of Object.values(ui)) {
    if (Array.isArray(val)) val.forEach((v) => add(v.voice || "abao", v));
    else add(val.voice || "abao", val);
  }
  return [...map.values()];
}

/** 某个关卡/话题用到的所有 {voice, sh}，用于预取音频 */
function itemEntries(item) {
  const pv = item.partner.voice || "adult";
  const out = [];
  const add = (voice, obj) => obj && obj.sh && out.push({ voice, sh: obj.sh });
  for (const turn of item.turns) {
    add(pv, turn.say);
    for (const c of turn.choices) {
      add("child", c);
      add(pv, c.reply);
    }
  }
  add("abao", item.finale);
  return out;
}
/** 某一轮用到的所有 {voice, sh}：角色这句 + 两个选项（孩子说的 + 角色回应的）——按需预取用，避免一次抢几十个请求 */
function turnEntries(item, turnIdx) {
  const turn = item.turns[turnIdx];
  if (!turn) return [];
  const pv = item.partner.voice || "adult";
  const out = [];
  const add = (voice, obj) => obj && obj.sh && out.push({ voice, sh: obj.sh });
  add(pv, turn.say);
  for (const c of turn.choices) {
    add("child", c);
    add(pv, c.reply);
  }
  return out;
}

__exports["collectLines"] = collectLines;
__exports["itemEntries"] = itemEntries;
__exports["turnEntries"] = turnEntries;
};

__mods["data/scenes.js"] = function (__exports, __require) {
// 情景对话闯关（6 关）
// 写法约定：勿(不)、伐(疑问助词)、搿(这)、个(的)、唻(了)、辣海(在)、呒没(没有)
// 每句 { sh: 上海话, zh: 普通话对照 }；voice 由渲染层按角色决定。

const scenes = [
  {
    id: "greet",
    title: "碰到阿婆",
    emoji: "👵",
    color: "#ffd166",
    partner: { name: "隔壁阿婆", emoji: "👵", voice: "adult" },
    intro: "早上，囡囡出门碰着了隔壁阿婆。",
    turns: [
      {
        say: { sh: "小囡，侬好呀！", zh: "小朋友，你好呀！" },
        choices: [
          {
            emoji: "👋",
            sh: "阿婆好！",
            zh: "阿婆好！",
            reply: { sh: "哎，老乖个！", zh: "哎，很乖的！" },
          },
          {
            emoji: "🌞",
            sh: "阿婆，侬早！",
            zh: "阿婆，您早！",
            reply: { sh: "侬早，侬早！", zh: "你早，你早！" },
          },
        ],
      },
      {
        say: { sh: "侬饭吃过伐？", zh: "你饭吃过了吗？" },
        choices: [
          {
            emoji: "🍚",
            sh: "吃过唻！",
            zh: "吃过了！",
            reply: { sh: "吃过就好，吃饱伐？", zh: "吃过就好，吃饱了吗？" },
          },
          {
            emoji: "🥣",
            sh: "还呒没吃。",
            zh: "还没吃。",
            reply: { sh: "哎哟，葛末快点回去吃饭！", zh: "哎哟，那么快点回去吃饭！" },
          },
        ],
      },
      {
        say: { sh: "侬叫啥名字呀？", zh: "你叫什么名字呀？" },
        choices: [
          {
            emoji: "👧",
            sh: "我叫囡囡。",
            zh: "我叫囡囡。",
            reply: { sh: "囡囡，名字老好听个！", zh: "囡囡，名字很好听的！" },
          },
          {
            emoji: "🧒",
            sh: "我是小囡。",
            zh: "我是小朋友。",
            reply: { sh: "小囡，真可爱！", zh: "小朋友，真可爱！" },
          },
        ],
      },
      {
        say: { sh: "阿婆要去买菜唻，再会！", zh: "阿婆要去买菜了，再见！" },
        choices: [
          {
            emoji: "👋",
            sh: "阿婆再会！",
            zh: "阿婆再见！",
            reply: { sh: "再会，明朝会！", zh: "再见，明天见！" },
          },
          {
            emoji: "👜",
            sh: "阿婆，再会，当心点！",
            zh: "阿婆，再见，小心点！",
            reply: { sh: "哎，真懂事！再会！", zh: "哎，真懂事！再见！" },
          },
        ],
      },
    ],
    finale: { sh: "侬会得搭阿婆打招呼唻，老来三个！", zh: "你会跟阿婆打招呼了，真棒！" },
  },

  {
    id: "market",
    title: "水果摊",
    emoji: "🍎",
    color: "#ff8a80",
    partner: { name: "卖水果个阿姨", emoji: "🧺", voice: "adult" },
    intro: "囡囡走到水果摊，阿姨笑眯眯个。",
    turns: [
      {
        say: { sh: "小朋友，侬要买啥个？", zh: "小朋友，你要买什么？" },
        choices: [
          {
            emoji: "🍎",
            sh: "阿姨，我要买一只苹果。",
            zh: "阿姨，我要买一个苹果。",
            reply: { sh: "苹果老甜个，拨侬挑只大个！", zh: "苹果很甜的，给你挑个大的！" },
          },
          {
            emoji: "🍌",
            sh: "阿姨，我要买两根香蕉。",
            zh: "阿姨，我要买两根香蕉。",
            reply: { sh: "香蕉也老好吃个！", zh: "香蕉也很好吃！" },
          },
        ],
      },
      {
        say: { sh: "还要点啥伐？", zh: "还要点什么吗？" },
        choices: [
          {
            emoji: "🍇",
            sh: "还要一串葡萄。",
            zh: "还要一串葡萄。",
            reply: { sh: "好个，葡萄酸酸甜甜，小囡侪欢喜。", zh: "好的，葡萄酸酸甜甜，小朋友都喜欢的。" },
          },
          {
            emoji: "🙅",
            sh: "勿要唻，谢谢侬。",
            zh: "不要了，谢谢你。",
            reply: { sh: "好个，拨侬装好唻。", zh: "好的，给你装好了。" },
          },
        ],
      },
      {
        say: { sh: "一共五块洋钿。", zh: "一共五块钱。" },
        choices: [
          {
            emoji: "💰",
            sh: "阿姨，拨侬钞票。",
            zh: "阿姨，给你钱。",
            reply: { sh: "谢谢侬，正好！", zh: "谢谢你，正好！" },
          },
          {
            emoji: "🙏",
            sh: "谢谢侬！",
            zh: "谢谢你！",
            reply: { sh: "勿客气，小囡真有礼貌！", zh: "不客气，小朋友真有礼貌！" },
          },
        ],
      },
      {
        say: { sh: "拿好，慢慢叫走！", zh: "拿好，慢慢走！" },
        choices: [
          {
            emoji: "👋",
            sh: "谢谢阿姨，再会！",
            zh: "谢谢阿姨，再见！",
            reply: { sh: "再会，下趟再来买！", zh: "再见，下次再来买！" },
          },
          {
            emoji: "🛍️",
            sh: "阿姨再会！",
            zh: "阿姨再见！",
            reply: { sh: "再会！", zh: "再见！" },
          },
        ],
      },
    ],
    finale: { sh: "侬会得自家买东西唻，老来三个！", zh: "你会自己买东西了，真棒！" },
  },

  {
    id: "dinner",
    title: "吃饭辰光",
    emoji: "🍚",
    color: "#a5d6a7",
    partner: { name: "姆妈", emoji: "👩", voice: "adult" },
    intro: "吃饭辰光到唻，姆妈喊囡囡吃饭。",
    turns: [
      {
        say: { sh: "囡囡，吃饭唻！", zh: "囡囡，吃饭了！" },
        choices: [
          {
            emoji: "🏃",
            sh: "来唻，来唻！",
            zh: "来了，来了！",
            reply: { sh: "快点坐好，小手放好。", zh: "快点坐好，小手放好。" },
          },
          {
            emoji: "🧸",
            sh: "再白相一歇歇！",
            zh: "再玩一小会儿！",
            reply: { sh: "好个，再白相一歇歇就吃饭。", zh: "好的，再玩一小会儿就吃饭。" },
          },
        ],
      },
      {
        say: { sh: "今朝有青菜搭小排，好吃伐？", zh: "今天有青菜和小排，好吃吗？" },
        choices: [
          {
            emoji: "😋",
            sh: "老好吃个！",
            zh: "很好吃！",
            reply: { sh: "好吃就多吃点。", zh: "好吃就多吃点。" },
          },
          {
            emoji: "🥬",
            sh: "我欢喜吃青菜！",
            zh: "我喜欢吃青菜！",
            reply: { sh: "青菜吃了长高高！", zh: "青菜吃了长高高！" },
          },
        ],
      },
      {
        say: { sh: "再吃一口伐？", zh: "再吃一口吗？" },
        choices: [
          {
            emoji: "🥄",
            sh: "好个，再吃一口。",
            zh: "好的，再吃一口。",
            reply: { sh: "哎，老乖个！", zh: "哎，很乖的！" },
          },
          {
            emoji: "🤰",
            sh: "吃饱唻，吃勿落唻。",
            zh: "吃饱了，吃不下了。",
            reply: { sh: "吃饱就好，勿要硬吃。", zh: "吃饱就好，不要硬吃。" },
          },
        ],
      },
      {
        say: { sh: "饭吃好唻，去汏汏手。", zh: "饭吃好了，去洗洗手。" },
        choices: [
          {
            emoji: "🧼",
            sh: "好个，我去汏手。",
            zh: "好的，我去洗手。",
            reply: { sh: "汏好手，阿拉去白相！", zh: "洗好手，我们去玩！" },
          },
          {
            emoji: "❤️",
            sh: "姆妈，谢谢侬！",
            zh: "妈妈，谢谢你！",
            reply: { sh: "囡囡老乖个！", zh: "囡囡真乖！" },
          },
        ],
      },
    ],
    finale: { sh: "好好吃饭，身体棒棒！", zh: "好好吃饭，身体棒棒！" },
  },

  {
    id: "polite",
    title: "谢谢搭对勿起",
    emoji: "🤝",
    color: "#90caf9",
    partner: { name: "隔壁小哥哥", emoji: "🧒", voice: "abao" },
    intro: "小哥哥搭囡囡一道白相。",
    turns: [
      {
        say: { sh: "哎哟，我撞着侬唻，对勿起！", zh: "哎哟，我撞到你了，对不起！" },
        choices: [
          {
            emoji: "😊",
            sh: "勿要紧！",
            zh: "没关系！",
            reply: { sh: "谢谢侬，侬真好！", zh: "谢谢你，你真好！" },
          },
          {
            emoji: "🙇",
            sh: "对勿起，我呒没看路。",
            zh: "对不起，我没看路。",
            reply: { sh: "勿要紧，大家当心点。", zh: "没关系，大家小心点。" },
          },
        ],
      },
      {
        say: { sh: "搿只小汽车拨侬白相。", zh: "这辆小汽车给你玩。" },
        choices: [
          {
            emoji: "🚗",
            sh: "谢谢侬！",
            zh: "谢谢你！",
            reply: { sh: "勿客气！", zh: "不客气！" },
          },
          {
            emoji: "🤩",
            sh: "真个拨我白相啊？谢谢侬！",
            zh: "真的给我玩啊？谢谢你！",
            reply: { sh: "真个，阿拉一道白相！", zh: "真的，我们一起玩！" },
          },
        ],
      },
      {
        say: { sh: "我请你吃糖。", zh: "我请你吃糖。" },
        choices: [
          {
            emoji: "🍬",
            sh: "谢谢侬，我欢喜吃糖！",
            zh: "谢谢你，我喜欢吃糖！",
            reply: { sh: "勿客气，拨侬一颗。", zh: "不客气，给你一颗。" },
          },
          {
            emoji: "🙅",
            sh: "谢谢侬，我勿吃糖。",
            zh: "谢谢你，我不吃糖。",
            reply: { sh: "好个，少吃糖，牙齿好！", zh: "好的，少吃糖，牙齿好！" },
          },
        ],
      },
      {
        say: { sh: "我要回去唻，再会！", zh: "我要回去了，再见！" },
        choices: [
          {
            emoji: "👋",
            sh: "再会，明朝再来白相！",
            zh: "再见，明天再来玩！",
            reply: { sh: "好个，明朝会！", zh: "好的，明天见！" },
          },
          {
            emoji: "🚪",
            sh: "再会！",
            zh: "再见！",
            reply: { sh: "再会！", zh: "再见！" },
          },
        ],
      },
    ],
    finale: { sh: "讲到谢谢搭对勿起，侬真有礼貌！", zh: "会说谢谢和对不起，你真懂礼貌！" },
  },

  {
    id: "park",
    title: "公园白相",
    emoji: "🪁",
    color: "#b39ddb",
    partner: { name: "爸爸", emoji: "👨", voice: "adult" },
    intro: "太阳老好个，爸爸带囡囡去公园白相。",
    turns: [
      {
        say: { sh: "囡囡，阿拉去公园白相好伐？", zh: "囡囡，我们去公园玩好吗？" },
        choices: [
          {
            emoji: "🥳",
            sh: "好个！阿拉去白相！",
            zh: "好的！我们去玩！",
            reply: { sh: "走，阿拉出发！", zh: "走，我们出发！" },
          },
          {
            emoji: "🏃‍♀️",
            sh: "好个，阿拉快点去！",
            zh: "好的，我们快点去！",
            reply: { sh: "慢慢叫走，当心车子。", zh: "慢慢走，小心车子。" },
          },
        ],
      },
      {
        say: { sh: "侬看，天浪向有一只小风筝！", zh: "你看，天上有一只小风筝！" },
        choices: [
          {
            emoji: "🪁",
            sh: "哇，老好看个！",
            zh: "哇，很好看！",
            reply: { sh: "是呀，飞得老高个！", zh: "是呀，飞得很高！" },
          },
          {
            emoji: "🤲",
            sh: "爸爸，我也要放风筝！",
            zh: "爸爸，我也要放风筝！",
            reply: { sh: "好个，等一歇阿拉一道放。", zh: "好的，等一会儿我们一起放。" },
          },
        ],
      },
      {
        say: { sh: "滑滑梯老高个，当心点！", zh: "滑滑梯很高的，小心点！" },
        choices: [
          {
            emoji: "🛝",
            sh: "晓得唻，我坐好再滑。",
            zh: "知道了，我坐好再滑。",
            reply: { sh: "哎，老乖个！", zh: "哎，很乖的！" },
          },
          {
            emoji: "😎",
            sh: "我勿怕，我要滑得快！",
            zh: "我不怕，我要滑得快！",
            reply: { sh: "慢点慢点，当心跌跤！", zh: "慢点慢点，小心摔跤！" },
          },
        ],
      },
      {
        say: { sh: "太阳落山唻，阿拉回去伐？", zh: "太阳落山了，我们回去吗？" },
        choices: [
          {
            emoji: "🌇",
            sh: "好个，再会，公园！",
            zh: "好的，再见，公园！",
            reply: { sh: "明朝再来白相！", zh: "明天再来玩！" },
          },
          {
            emoji: "⏳",
            sh: "我还想再白相一歇歇。",
            zh: "我还想再玩一小会儿。",
            reply: { sh: "好个，就再白相五分钟。", zh: "好的，就再玩五分钟。" },
          },
        ],
      },
    ],
    finale: { sh: "公园白相真开心！侬老来三个！", zh: "在公园玩真开心！你真棒！" },
  },

  {
    id: "bedtime",
    title: "困觉唻",
    emoji: "🌙",
    color: "#7986cb",
    partner: { name: "姆妈", emoji: "👩", voice: "adult" },
    intro: "夜到唻，月亮出来唻。",
    turns: [
      {
        say: { sh: "夜到唻，囡囡，好困觉唻。", zh: "天黑了，囡囡，该睡觉了。" },
        choices: [
          {
            emoji: "🌙",
            sh: "我勿要困觉，我还要白相！",
            zh: "我不要睡觉，我还要玩！",
            reply: { sh: "白相了一日唻，要早点困个。", zh: "玩了一天了，要早点睡的。" },
          },
          {
            emoji: "🛁",
            sh: "好个，我去汏浴。",
            zh: "好的，我去洗澡。",
            reply: { sh: "乖个，汏好浴就困觉。", zh: "乖，洗好澡就睡觉。" },
          },
        ],
      },
      {
        say: { sh: "牙齿刷好唻伐？", zh: "牙齿刷好了吗？" },
        choices: [
          {
            emoji: "🪥",
            sh: "刷好唻，老干净个！",
            zh: "刷好了，很干净的！",
            reply: { sh: "拨姆妈看看，哎，真干净！", zh: "给妈妈看看，哎，真干净！" },
          },
          {
            emoji: "😅",
            sh: "还呒没刷好。",
            zh: "还没刷好。",
            reply: { sh: "葛末快点去刷，刷好就困觉。", zh: "那么快点去刷，刷好就睡觉。" },
          },
        ],
      },
      {
        say: { sh: "姆妈搭侬讲只故事好伐？", zh: "妈妈给你讲个故事好吗？" },
        choices: [
          {
            emoji: "📖",
            sh: "好个！我要听故事！",
            zh: "好的！我要听故事！",
            reply: { sh: "好，乖乖坐好，姆妈就讲。", zh: "好，乖乖坐好，妈妈就讲。" },
          },
          {
            emoji: "🗣️",
            sh: "我自家会得讲！",
            zh: "我自己会讲！",
            reply: { sh: "哎，侬老来三个！讲拨姆妈听。", zh: "哎，你真棒！讲给妈妈听。" },
          },
        ],
      },
      {
        say: { sh: "故事讲好唻，眼睛闭起来。", zh: "故事讲好了，眼睛闭起来。" },
        choices: [
          {
            emoji: "😴",
            sh: "姆妈，明朝会！",
            zh: "妈妈，明天见！",
            reply: { sh: "明朝会，早点困！", zh: "明天见，早点睡！" },
          },
          {
            emoji: "🌠",
            sh: "明朝再讲一只故事好伐？",
            zh: "明天再讲一个故事好吗？",
            reply: { sh: "好个，明朝再讲。早点困！", zh: "好的，明天再讲。早点睡！" },
          },
        ],
      },
    ],
    finale: { sh: "明朝会，困得香香个！", zh: "明天见，睡得香香的！" },
  },
];

__exports["scenes"] = scenes;
};

__mods["data/chat.js"] = function (__exports, __require) {
// 搭阿宝讲闲话（自由聊天 · 话题树，完全离线）
// 与 scenes.js 同构；partner 固定是阿宝（voice: "abao"）。

const chatTopics = [
  {
    id: "chat-food",
    title: "吃饭",
    emoji: "🍚",
    color: "#ffe082",
    partner: { name: "阿宝", emoji: "🧒", voice: "abao" },
    intro: "阿宝摸摸肚皮，肚皮咕噜咕噜叫。",
    turns: [
      {
        say: { sh: "囡囡，侬欢喜吃啥个？", zh: "囡囡，你喜欢吃什么？" },
        choices: [
          {
            emoji: "🍜",
            sh: "我欢喜吃面面！",
            zh: "我喜欢吃面条！",
            reply: { sh: "面面老好吃个！我欢喜吃馄饨。", zh: "面条很好吃的！我喜欢吃馄饨。" },
          },
          {
            emoji: "🍎",
            sh: "我欢喜吃苹果！",
            zh: "我喜欢吃苹果！",
            reply: { sh: "苹果甜咪咪，我也欢喜！", zh: "苹果甜滋滋的，我也喜欢！" },
          },
        ],
      },
      {
        say: { sh: "早浪向侬吃啥个？", zh: "早上你吃什么？" },
        choices: [
          {
            emoji: "🥛",
            sh: "我吃牛奶搭面包。",
            zh: "我吃牛奶和面包。",
            reply: { sh: "牛奶吃了长高高！", zh: "牛奶喝了长高高！" },
          },
          {
            emoji: "🥟",
            sh: "我吃小笼馒头。",
            zh: "我吃小笼包。",
            reply: { sh: "小笼馒头老好吃个！", zh: "小笼包很好吃的！" },
          },
        ],
      },
      {
        say: { sh: "假使侬有一只大蛋糕，侬拨啥人吃？", zh: "假如你有一个大蛋糕，你给谁吃？" },
        choices: [
          {
            emoji: "🎂",
            sh: "拨姆妈吃！",
            zh: "给妈妈吃！",
            reply: { sh: "侬真孝顺！姆妈要开心煞唻！", zh: "你真孝顺！妈妈要开心死了！" },
          },
          {
            emoji: "👵",
            sh: "拨阿婆吃蛋糕！",
            zh: "给阿婆吃蛋糕！",
            reply: { sh: "阿婆听了要笑唻！", zh: "阿婆听了要笑了！" },
          },
        ],
      },
    ],
    finale: { sh: "吃饱饱，身体好！囡囡真乖！", zh: "吃饱饱，身体好！囡囡真乖！" },
  },

  {
    id: "chat-play",
    title: "白相",
    emoji: "🎠",
    color: "#ffcc80",
    partner: { name: "阿宝", emoji: "🧒", voice: "abao" },
    intro: "阿宝拿了一只皮球过来。",
    turns: [
      {
        say: { sh: "囡囡，今朝侬想到啥地方白相？", zh: "囡囡，今天你想去哪里玩？" },
        choices: [
          {
            emoji: "🛝",
            sh: "我想去公园！",
            zh: "我想去公园！",
            reply: { sh: "公园里向有滑滑梯，老好白相个！", zh: "公园里有滑滑梯，很好玩的！" },
          },
          {
            emoji: "🏖️",
            sh: "我想去海边！",
            zh: "我想去海边！",
            reply: { sh: "海边有沙子，可以搭城堡！", zh: "海边有沙子，可以搭城堡！" },
          },
        ],
      },
      {
        say: { sh: "白相个辰光，侬欢喜搭啥人一道？", zh: "玩的时候，你喜欢和谁一起？" },
        choices: [
          {
            emoji: "👩",
            sh: "我要搭姆妈一道！",
            zh: "我要和妈妈一起！",
            reply: { sh: "搭姆妈一道白相，真开心！", zh: "和妈妈一起玩，真开心！" },
          },
          {
            emoji: "🧒",
            sh: "我要搭小哥哥一道！",
            zh: "我要和小哥哥一起！",
            reply: { sh: "搭小哥哥一道，可以一道奔！", zh: "和小哥哥一起，可以一起跑！" },
          },
        ],
      },
      {
        say: { sh: "白相好唻，侬会得自家收玩具伐？", zh: "玩好了，你会自己收玩具吗？" },
        choices: [
          {
            emoji: "🧸",
            sh: "会个！我自家收！",
            zh: "会的！我自己收！",
            reply: { sh: "侬老来三个！玩具要谢谢侬！", zh: "你真棒！玩具要谢谢你！" },
          },
          {
            emoji: "🤝",
            sh: "我搭姆妈一道收。",
            zh: "我和妈妈一起收。",
            reply: { sh: "好个，阿拉一道收！", zh: "好的，我们一起收！" },
          },
        ],
      },
    ],
    finale: { sh: "今朝白相得真开心！", zh: "今天玩得真开心！" },
  },

  {
    id: "chat-animals",
    title: "小动物",
    emoji: "🐶",
    color: "#c5e1a5",
    partner: { name: "阿宝", emoji: "🧒", voice: "abao" },
    intro: "阿宝学小狗叫：汪汪汪！",
    turns: [
      {
        say: { sh: "侬最欢喜啥个小动物？", zh: "你最喜欢什么小动物？" },
        choices: [
          {
            emoji: "🐶",
            sh: "我欢喜小狗！",
            zh: "我喜欢小狗！",
            reply: { sh: "小狗汪汪汪，老可爱个！", zh: "小狗汪汪汪，很可爱的！" },
          },
          {
            emoji: "🐱",
            sh: "我欢喜小猫！",
            zh: "我喜欢小猫！",
            reply: { sh: "小猫喵喵喵，老可爱个！", zh: "小猫喵喵喵，很可爱的！" },
          },
        ],
      },
      {
        say: { sh: "小狗欢喜吃啥个？", zh: "小狗喜欢吃什么？" },
        choices: [
          {
            emoji: "🦴",
            sh: "小狗欢喜吃肉骨头！",
            zh: "小狗喜欢吃肉骨头！",
            reply: { sh: "对个！肉骨头香喷喷！", zh: "对的！肉骨头香喷喷！" },
          },
          {
            emoji: "🥕",
            sh: "小狗欢喜吃萝卜！",
            zh: "小狗喜欢吃萝卜！",
            reply: { sh: "小狗勿大欢喜萝卜，伊欢喜肉骨头。", zh: "小狗不太喜欢萝卜，它喜欢肉骨头。" },
          },
        ],
      },
      {
        say: { sh: "小猫困觉个辰光，是哪能个？", zh: "小猫睡觉的时候，是怎么样的？" },
        choices: [
          {
            emoji: "😴",
            sh: "小猫困觉呼噜呼噜。",
            zh: "小猫睡觉呼噜呼噜。",
            reply: { sh: "对个，小猫呼噜呼噜，老适意个！", zh: "对的，小猫呼噜呼噜，很舒服的！" },
          },
          {
            emoji: "🐕",
            sh: "小猫困觉汪汪汪。",
            zh: "小猫睡觉汪汪汪。",
            reply: { sh: "汪汪汪是小狗呀！小猫是呼噜呼噜。", zh: "汪汪汪是小狗呀！小猫是呼噜呼噜。" },
          },
        ],
      },
    ],
    finale: { sh: "小动物侪是阿拉个好伙伴！", zh: "小动物都是我们的好朋友！" },
  },

  {
    id: "chat-story",
    title: "讲故事",
    emoji: "🌙",
    color: "#b39ddb",
    partner: { name: "阿宝", emoji: "🧒", voice: "abao" },
    intro: "阿宝抱了一本图画书过来。",
    turns: [
      {
        say: { sh: "囡囡，侬欢喜听啥个故事？", zh: "囡囡，你喜欢听什么故事？" },
        choices: [
          {
            emoji: "🐰",
            sh: "我欢喜小白兔！",
            zh: "我喜欢小白兔！",
            reply: { sh: "小白兔欢喜吃萝卜，蹦蹦跳跳老可爱个！", zh: "小白兔喜欢吃萝卜，蹦蹦跳跳很可爱的！" },
          },
          {
            emoji: "🐻",
            sh: "我欢喜小熊！",
            zh: "我喜欢小熊！",
            reply: { sh: "小熊胖乎乎，走起路来一摇一摆！", zh: "小熊胖乎乎的，走起路来一摇一摆！" },
          },
        ],
      },
      {
        say: { sh: "假使侬是小鸟，侬想飞到啥地方去？", zh: "假如你是小鸟，你想飞到哪里去？" },
        choices: [
          {
            emoji: "☁️",
            sh: "我要飞到云高头！",
            zh: "我要飞到云上面！",
            reply: { sh: "云高头软绵绵，像棉花糖！", zh: "云上面软绵绵，像棉花糖！" },
          },
          {
            emoji: "🌳",
            sh: "我要飞到树高头！",
            zh: "我要飞到树上面！",
            reply: { sh: "树高头有小鸟个窝，老适意个！", zh: "树上面有小鸟的窝，很舒服的！" },
          },
        ],
      },
      {
        say: { sh: "故事讲完唻，侬会得讲拨啥人听？", zh: "故事讲完了，你会讲给谁听？" },
        choices: [
          {
            emoji: "👩",
            sh: "我讲拨姆妈听！",
            zh: "我讲给妈妈听！",
            reply: { sh: "姆妈一定老欢喜听！", zh: "妈妈一定很喜欢听！" },
          },
          {
            emoji: "👵",
            sh: "我讲拨阿婆听！",
            zh: "我讲给阿婆听！",
            reply: { sh: "阿婆要夸侬老来三个！", zh: "阿婆要夸你真棒！" },
          },
        ],
      },
    ],
    finale: { sh: "夜里向听故事，困得香香个！", zh: "晚上听故事，睡得香香的！" },
  },

  {
    id: "chat-happy",
    title: "今朝开心伐",
    emoji: "😊",
    color: "#f8bbd0",
    partner: { name: "阿宝", emoji: "🧒", voice: "abao" },
    intro: "阿宝笑眯眯个看着囡囡。",
    turns: [
      {
        say: { sh: "囡囡，今朝开心伐？", zh: "囡囡，今天开心吗？" },
        choices: [
          {
            emoji: "😄",
            sh: "老开心个！",
            zh: "很开心！",
            reply: { sh: "为啥开心呀？讲拨我听听。", zh: "为什么开心呀？讲给我听听。" },
          },
          {
            emoji: "🥺",
            sh: "有点勿开心。",
            zh: "有点不开心。",
            reply: { sh: "勿开心就抱一抱，等一歇会得好个。", zh: "不开心就抱一抱，等一会儿会好的。" },
          },
        ],
      },
      {
        say: { sh: "啥个事体会让侬笑起来？", zh: "什么事情会让你笑起来？" },
        choices: [
          {
            emoji: "🤗",
            sh: "姆妈抱我！",
            zh: "妈妈抱我！",
            reply: { sh: "抱一抱，笑一笑，烦恼跑脱了！", zh: "抱一抱，笑一笑，烦恼跑掉了！" },
          },
          {
            emoji: "🎈",
            sh: "白相气球！",
            zh: "玩气球！",
            reply: { sh: "气球飞呀飞，越飞越高！", zh: "气球飞呀飞，越飞越高！" },
          },
        ],
      },
      {
        say: { sh: "囡囡，阿宝想搭侬做好朋友，好伐？", zh: "囡囡，阿宝想和你做好朋友，好吗？" },
        choices: [
          {
            emoji: "🤝",
            sh: "好个！阿拉做好朋友！",
            zh: "好的！我们做好朋友！",
            reply: { sh: "拉钩钩，好朋友！", zh: "拉钩钩，好朋友！" },
          },
          {
            emoji: "❤️",
            sh: "好个，我欢喜阿宝！",
            zh: "好的，我喜欢阿宝！",
            reply: { sh: "我也老欢喜侬个！", zh: "我也很喜欢你的！" },
          },
        ],
      },
    ],
    finale: { sh: "囡囡，明朝再来搭阿宝讲闲话！", zh: "囡囡，明天再来和阿宝聊天！" },
  },
];

__exports["chatTopics"] = chatTopics;
};

__mods["data/ui.js"] = function (__exports, __require) {
// 界面旁白与表扬语（同样会生成上海话音频）
// voice: "abao" = 阿宝的声音

const ui = {
  homeGreeting: {
    sh: "侬好，我是阿宝！阿拉一道来讲上海话好伐？",
    zh: "你好，我是阿宝！我们一起来讲上海话好吗？",
    voice: "abao",
  },
  homeAgain: {
    sh: "阿拉再白相一歇好伐？",
    zh: "我们再玩一会儿好吗？",
    voice: "abao",
  },
  complete: {
    sh: "全部讲对唻，侬老来三个！",
    zh: "全部说对了，你真棒！",
    voice: "abao",
  },
  praise: [
    { sh: "老来三个！", zh: "真棒！", voice: "abao" },
    { sh: "灵个！", zh: "真灵！", voice: "abao" },
    { sh: "侬真聪明！", zh: "你真聪明！", voice: "abao" },
    { sh: "老灵个！", zh: "真机灵！", voice: "abao" },
    { sh: "交关好！", zh: "非常好！", voice: "abao" },
  ],
};

__exports["ui"] = ui;
};

__mods["js/parent.js"] = function (__exports, __require) {
// 家长角落：台词对照试听、语音 A/B、可选「随便聊」本机服务、进度与缓存
const { scenes } = __require("data/scenes.js");
const { chatTopics } = __require("data/chat.js");
const { ui } = __require("data/ui.js");
const { collectLines } = __require("js/lines.js");
const { getSettings, setSetting, resetProgress } = __require("js/store.js");
const { speak: playerSpeak, stopAll: playerStopAll, loadManifest } = __require("js/player.js");
const { pingServer } = __require("js/chat.js");

const VOICE_LABEL = { adult: "大人", abao: "阿宝", child: "囡囡" };

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function mountParent(root, { onBack, speak }) {
  let tab = "script";
  const allLines = collectLines({ scenes, chatTopics, ui });

  root.innerHTML = `
    <header class="topbar">
      <button class="icon-btn" id="pBack" aria-label="回首页">🏠</button>
      <h1>家长角落</h1>
      <span style="width:60px"></span>
    </header>
    <div class="tabs" role="tablist">
      <button data-tab="script" role="tab">台词对照</button>
      <button data-tab="voice" role="tab">语音</button>
      <button data-tab="settings" role="tab">设置</button>
    </div>
    <div id="pBody"></div>
  `;
  const body = root.querySelector("#pBody");
  root.querySelector("#pBack").addEventListener("click", () => {
    playerStopAll();
    onBack();
  });
  root.querySelectorAll(".tabs button").forEach((b) => {
    b.addEventListener("click", () => {
      tab = b.dataset.tab;
      playerStopAll();
      render();
    });
  });

  function render() {
    root.querySelectorAll(".tabs button").forEach((b) => b.classList.toggle("on", b.dataset.tab === tab));
    if (tab === "script") renderScript();
    else if (tab === "voice") renderVoice();
    else renderSettings();
  }

  /* ---------- 台词对照 ---------- */
  function renderScript() {
    const group = (title, list) => {
      const rows = list
        .map((l) => {
          return `
            <div class="script-row">
              <div class="txt">
                <div class="sh">${esc(l.sh)}</div>
                <div class="zh"><span class="tag">${VOICE_LABEL[l.voice] || l.voice}</span>${esc(l.zh || "")}</div>
              </div>
              <button class="play" data-k="${esc(l.key)}" data-voice="${esc(l.voice)}" aria-label="试听：${esc(l.sh)}">🔊</button>
            </div>`;
        })
        .join("");
      return `<div class="panel script-group"><h2>${esc(title)}</h2>${rows}</div>`;
    };

    const byKey = new Map(allLines.map((l) => [l.key, l]));
    const sceneLines = [];
    const chatLines = [];
    const uiLines = [];
    const pushDialog = (arr, item) => {
      const pv = item.partner.voice || "adult";
      const add = (voice, obj) => arr.push({ voice, sh: obj.sh, zh: obj.zh, key: keyOf(voice, obj.sh) });
      for (const t of item.turns) {
        add(pv, t.say);
        for (const c of t.choices) {
          add("child", c);
          add(pv, c.reply);
        }
      }
      add("abao", item.finale);
    };
    for (const s of scenes) pushDialog(sceneLines, s);
    for (const s of chatTopics) pushDialog(chatLines, s);
    for (const val of Object.values(ui)) {
      if (Array.isArray(val)) val.forEach((v) => uiLines.push({ voice: v.voice || "abao", sh: v.sh, zh: v.zh, key: keyOf(v.voice || "abao", v.sh) }));
      else uiLines.push({ voice: val.voice || "abao", sh: val.sh, zh: val.zh, key: keyOf(val.voice || "abao", val.sh) });
    }

    body.innerHTML = `
      <div class="panel">
        <p>点 🔊 可以逐句试听。上海话写法遵循《上海话大词典》约定（勿、伐、搿、个、唻、辣海、呒没），有疑问的讲法见 <b>docs/台词对照.md</b> 的核对清单，请长辈过目。</p>
      </div>
      ${group("情景闯关（按顺序）", sceneLines)}
      ${group("搭阿宝讲闲话（按顺序）", chatLines)}
      ${group("界面旁白与表扬语", uiLines)}
    `;
    body.querySelectorAll(".play").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const voice = btn.dataset.voice;
        const l = byKey.get(btn.dataset.k);
        if (!l) return;
        playerStopAll();
        const r = await speak(voice, l.sh, l.zh);
        if (r && r.fallback && tab === "script") flashNote("这句还没有本地音频，正在用浏览器的普通话语音代替。");
      });
    });
  }

  function keyOf(voice, sh) {
    const l = allLines.find((x) => x.voice === voice && x.sh === sh.trim());
    return l ? l.key : "";
  }

  function flashNote(text) {
    const old = body.querySelector(".note-live");
    if (old) old.remove();
    const div = document.createElement("div");
    div.className = "panel note-live";
    div.innerHTML = `<p>${esc(text)}</p>`;
    body.prepend(div);
    setTimeout(() => div.remove(), 4000);
  }

  /* ---------- 语音 ---------- */
  async function renderVoice() {
    const settings = getSettings();
    const manifest = await loadManifest();
    let nVits = 0;
    let nCosy = 0;
    for (const l of allLines) {
      const e = manifest[l.key];
      if (e && e.vits) nVits++;
      if (e && e.cosy) nCosy++;
    }
    const total = allLines.length;
    body.innerHTML = `
      <div class="panel">
        <h2>用哪套上海话语音</h2>
        <div class="row">
          <div class="seg" id="voiceSeg">
            <button data-v="cosy" class="${settings.voice === "cosy" ? "on" : ""}">CosyVoice2-Wu（默认）</button>
            <button data-v="vits" class="${settings.voice === "vits" ? "on" : ""}">VITS（备用）</button>
          </div>
        </div>
        <p>本地音频覆盖：CosyVoice2-Wu <b>${nCosy}/${total}</b> 句；VITS（备用）<b>${nVits}/${total}</b> 句。某句缺所选音色时会先拿另一套本地音频顶上，两套都没有才用浏览器的普通话语音代替。</p>
        <div class="row">
          <button class="small-btn primary" id="testVoice">🔊 试听：侬好，我是阿宝！</button>
        </div>
        <p class="hint">生成 / 补齐音频（免费，本机离线跑，详见 README）：<br>
          <code>scripts\\tts_cosy\\run.cmd</code>（CosyVoice2-Wu，默认音色；无独显时每句约半分钟，可后台跑）<br>
          <code>scripts\\tts_vits\\run.cmd</code>（VITS 备用音色，几分钟跑完）<br>
          最后 <code>node scripts\\encode_mp3.mjs</code> 压 mp3、<code>npm run build</code> 重新打包。
        </p>
      </div>
      <div class="panel">
        <h2>说明</h2>
        <p>· 所有台词音频都是提前生成好（CosyVoice2-Wu，mp3 48kbps）、跟着网页一起发布的，App 运行时<b>不联网、不调任何付费接口</b>，手机装上主屏幕后断网也能玩。<br>
        · 音色区分：CosyVoice 用同一提示音，靠语速区分角色（囡囡偏快、阿宝略快、大人略慢）；VITS 备用音色同理。<br>
        · 换台词后先运行 <code>node scripts/check_content.mjs</code>，再跑生成脚本，最后 <code>node scripts/encode_mp3.mjs</code> 与 <code>npm run build</code>。</p>
      </div>
    `;
    body.querySelectorAll("#voiceSeg button").forEach((b) => {
      b.addEventListener("click", async () => {
        setSetting("voiceTouched", true);
        setSetting("voice", b.dataset.v);
        if (b.dataset.v === "cosy" && nCosy === 0) {
          alert("本机还没有生成 CosyVoice 音频，会用 VITS / 浏览器语音顶上。跑完 scripts\\tts_cosy\\run.cmd 后再切过来。");
        }
        playerStopAll();
        renderVoice();
      });
    });
    body.querySelector("#testVoice").addEventListener("click", async () => {
      playerStopAll();
      const r = await playerSpeak("abao", ui.homeGreeting.sh, ui.homeGreeting.zh);
      if (r.fallback) flashNote("这句还没有本地音频，现在听到的是浏览器普通话语音。请先运行生成脚本。");
    });
  }

  /* ---------- 设置 ---------- */
  function renderSettings() {
    const s = getSettings();
    body.innerHTML = `
      <div class="panel">
        <h2>显示</h2>
        <label class="check"><input type="checkbox" id="showZh" ${s.showZh ? "checked" : ""}> 显示普通话小字（给家长看，孩子不识字可以关掉）</label>
      </div>
      <div class="panel">
        <h2>阿宝随便聊（可选 · 需要家里电脑开着）</h2>
        <p>默认聊天走离线话题树，不需要这个。想让阿宝「随便聊」时由本机大模型现编一句上海话，在电脑上运行 <code>local_server\\start.cmd</code>，再把地址填在下面（同一个 Wi-Fi 下）。</p>
        <div class="row">
          <label class="check"><input type="checkbox" id="chatEnabled" ${s.chatEnabled ? "checked" : ""}> 启用</label>
        </div>
        <div class="row">
          <input type="url" id="chatServer" placeholder="例如 http://192.168.1.10:8765" value="${esc(s.chatServer || "")}" autocomplete="off" spellcheck="false">
          <button class="small-btn" id="testServer">测试连接</button>
        </div>
        <div class="row"><span class="status" id="serverStatus"></span></div>
      </div>
      <div class="panel">
        <h2>进度与缓存</h2>
        <div class="row">
          <button class="small-btn danger" id="resetProgress">重置星星进度</button>
          <button class="small-btn" id="clearCache">清空离线缓存</button>
        </div>
        <p class="hint">进度和设置只保存在这台设备上，没有账号、没有统计、没有广告。</p>
      </div>
      <div class="panel">
        <h2>来源与许可</h2>
        <p class="hint">
          · 上海话音色：CjangCjengh/Shanghainese-TTS（VITS，模型禁止商用，个人自用）；可选 ASLP-lab/WenetSpeech-Wu-Speech-Generation（CosyVoice2-Wu，Apache-2.0）。<br>
          · 用词与写法参考：x-yy-x/WuTalk 沪语词表、《上海话大词典》正字约定（jdhe1120/shanghainese-asr-evals）。<br>
          · 全部台词为自写，仅供家庭学习使用。
        </p>
      </div>
    `;

    body.querySelector("#showZh").addEventListener("change", (e) => setSetting("showZh", e.target.checked));
    body.querySelector("#chatEnabled").addEventListener("change", (e) => setSetting("chatEnabled", e.target.checked));
    const urlInput = body.querySelector("#chatServer");
    urlInput.addEventListener("change", () => setSetting("chatServer", urlInput.value.trim()));
    body.querySelector("#testServer").addEventListener("click", async () => {
      setSetting("chatServer", urlInput.value.trim());
      const st = body.querySelector("#serverStatus");
      st.className = "status";
      st.textContent = "正在连接…";
      const r = await pingServer(urlInput.value);
      if (r.ok) {
        st.className = "status ok";
        st.textContent = `连上啦：语音 ${r.tts ? "就绪" : "不可用"}，大模型 ${r.llm ? "就绪" : "不可用"}`;
      } else {
        st.className = "status bad";
        st.textContent = "连不上。确认电脑上 local_server 已启动、手机和电脑在同一个 Wi-Fi。";
      }
    });
    body.querySelector("#resetProgress").addEventListener("click", () => {
      if (confirm("把全部星星进度清空？")) {
        resetProgress();
        alert("已经清空。");
      }
    });
    body.querySelector("#clearCache").addEventListener("click", async () => {
      if (!("caches" in window)) return;
      if (!confirm("清空离线缓存并重新加载？（星星进度不会丢）")) return;
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => caches.delete(k)));
      location.reload();
    });
  }

  render();
}
__exports["mountParent"] = mountParent;
};

__mods["app.js"] = function (__exports, __require) {
// 阿宝讲上海话 —— 主程序（原生 JS，无构建）
const { scenes } = __require("data/scenes.js");
const { chatTopics } = __require("data/chat.js");
const { ui } = __require("data/ui.js");
const { addStar, totalStars, getSettings, hasStar } = __require("js/store.js");
const { speak, speakUrl, stopAll, prefetch } = __require("js/player.js");
const { turnEntries } = __require("js/lines.js");
const { recorderSupported, startRecording, stopRecording, blobToUrl, releaseMic } = __require("js/recorder.js");
const { chatServerUrl, askLocal } = __require("js/chat.js");
const { mountParent } = __require("js/parent.js");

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

};
__require("app.js");
})();
