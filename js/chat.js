// 可选「阿宝随便聊」：把孩子的选择发给家里电脑上的本地服务（local_server/server.py），
// 由本地大模型生成一句短上海话 + 本机 VITS 合成音频后返回。连不上就返回 null，调用方落回话题树预设回复。

const TIMEOUT_MS = 4500;

function normalizeBase(url) {
  let u = (url || "").trim();
  if (!u) return "";
  if (!/^https?:\/\//i.test(u)) u = "http://" + u;
  return u.replace(/\/+$/, "");
}

export function chatServerUrl(settings) {
  if (!settings || !settings.chatEnabled) return "";
  return normalizeBase(settings.chatServer);
}

/** 测试本地服务是否在线；返回 {ok, llm, tts} 或 {ok:false} */
export async function pingServer(base) {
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
export async function askLocal(base, { topic, child, turns }) {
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