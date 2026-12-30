// 统一播放：本地预生成音频（manifest）→ 浏览器语音兜底（普通话）
// 所有台词的音频文件名 = lineKey(voice, sh)，预生成脚本按同一规则写 audio/manifest.json。

import { lineKey } from "./keys.js";
import { getSettings } from "./store.js";

let manifest = null;
let manifestPromise = null;
const audio = new Audio();
audio.preload = "auto";
let token = 0;
let currentUrl = null;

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

export async function loadManifest() {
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

export function provider() {
  return getSettings().voice === "cosy" ? "cosy" : "vits";
}

/** 某句在当前设置下有没有本地音频；返回相对路径或 null */
export async function clipUrl(voice, sh) {
  const m = await loadManifest();
  const key = lineKey(voice, sh.trim());
  const entry = m[key];
  if (!entry) return null;
  // 所选音色缺失时，先用另一套已有音频顶上（cosy ↔ vits），都没有才退回浏览器普通话
  const p = provider();
  const other = p === "cosy" ? "vits" : "cosy";
  return entry[p] || entry[other] || null;
}

// 播放一个 URL，返回 { ended:boolean }；被新播放打断则 ended=false
function playUrl(url) {
  const my = ++token;
  stopSpeaking();
  return new Promise((resolve) => {
    let finished = false;
    // 兜底：网络卡住 / 音频加载不出来时，最多等 8 秒就往下走，不让孩子干等
    const hard = setTimeout(() => {
      if (my === token) fin(false);
    }, 8000);
    const fin = (ended) => {
      if (finished) return;
      finished = true;
      clearTimeout(hard);
      audio.onended = null;
      audio.onerror = null;
      resolve({ ended });
    };
    audio.onended = () => fin(true);
    audio.onerror = () => fin(false);
    audio.src = url;
    audio.currentTime = 0;
    currentUrl = url;
    const p = audio.play();
    if (p && p.catch) {
      p.catch(() => fin(false));
    }
    // 兜底：万一 onended 不触发（部分 iOS 后台情况），按已知时长结束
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
  if (currentUrl) {
    try {
      audio.pause();
    } catch (e) {}
    currentUrl = null;
  }
  return loadVoices().then((voices) => {
    if (my !== token) return { ended: false, fallback: true };
    const u = new SpeechSynthesisUtterance(text);
    u.lang = "zh-CN";
    const zh = voices.filter((v) => /^zh|cmn|Chinese/i.test(v.lang + " " + v.name));
    const prefer =
      zh.find((v) => /Xiaoxiao|Xiaoyi|Tingting|婷婷|晓晓/i.test(v.name)) || zh[0];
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
 * @param {string} zh  普通话（仅兜底用，以及无障碍标签）
 * @returns {Promise<{ended:boolean, fallback:boolean}>}
 */
export async function speak(voice, sh, zh) {
  const url = await clipUrl(voice, sh);
  if (url) {
    const target = new URL(url, location.href).href;
    // 不带缓存破坏参数：SW 与服务端都能命中缓存
    const res = await playUrl(target);
    if (res.ended) return { ended: true, fallback: false };
    // 播放失败（比如文件被删了/解码失败）→ 浏览器兜底
    return browserSpeak(zh || sh);
  }
  return browserSpeak(zh || sh);
}

/** 播放任意 URL（可选「随便聊」服务端返回的音频） */
export function speakUrl(url) {
  return playUrl(new URL(url, location.href).href);
}

export function stop() {
  token++;
  try {
    audio.pause();
    audio.currentTime = 0;
  } catch (e) {}
  currentUrl = null;
  loadVoices(); // 预热
  stopSpeaking();
}

/** 从当前屏幕切走时调用：打断一切声音 */
export function stopAll() {
  stop();
}

/**
 * 逐句顺序预取（同一时间只有一个请求，不跟正在播的音频抢带宽）；
 * 单个失败直接跳过，绝不抛错。data: 开头的（单文件版）不用取。
 */
export async function prefetch(entries) {
  for (const { voice, sh } of entries) {
    try {
      const url = await clipUrl(voice, sh);
      if (!url || url.startsWith("data:")) continue;
      const abs = new URL(url, location.href).href;
      if (abs === currentUrl) continue;
      await fetch(abs, { cache: "force-cache" });
    } catch (e) {
      /* 预取失败无所谓，真到播的时候还会再取一次 */
    }
  }
}
