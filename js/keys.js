// 台词 → 音频文件名的稳定哈希（浏览器与 Node / Python 三端一致）
// FNV-1a 32 位，输入为 UTF-8 字节的 `${voice}|${text}`，输出 8 位十六进制。

const encoder = new TextEncoder();

export function fnv1a(str) {
  const bytes = encoder.encode(str);
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i];
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

export function lineKey(voice, text) {
  return fnv1a(`${voice}|${text}`);
}