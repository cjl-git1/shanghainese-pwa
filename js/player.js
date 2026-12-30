// 统一播放：本地预生成音频（manifest）→ 浏览器语音兜底（普通话）
// 所有台词的音频文件名 = lineKey(voice, sh)，预生成脚本按同一规则写 audio/manifest.json。
//
// 播放策略（弱网优化）：
//  1) 每句音频只用一个 fetch 取一次，取完整成 Blob 再交给 <audio> 播（blob URL 不会播一半卡住）；
//  2) 预取和播放共用同一份进行中的请求（fetchClip），不会重复下载、不会互相抢带宽；
//  3) 取音频超过 10 秒没拿到 → 这句立刻改用浏览器普通话语音，绝不让流程卡住或没声音。

import { lineKey } from "./keys.js";
import { getSettings } from "./store.js";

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

/** 某句在当前设置下有没有本地音频；返回相对路径或 null（所选音色缺失时先用另一套顶上） */
export async function clipUrl(voice, sh) {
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
export async function speak(voice, sh, zh) {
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
export function speakUrl(url) {
  return playUrl(new URL(url, location.href).href);
}

export function stop() {
  token++;
  try {
    audio.pause();
    audio.currentTime = 0;
  } catch (e) {}
  loadVoices(); // 预热
  stopSpeaking();
}

/** 从当前屏幕切走时调用：打断一切声音 */
export function stopAll() {
  stop();
}

/**
 * 逐句顺序预取（同一时间只有一个下载；和播放共用 fetchClip，不会重复取）。
 * 单个失败直接跳过，绝不抛错。data: 开头的（单文件版）不用取。
 */
export async function prefetch(entries) {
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
