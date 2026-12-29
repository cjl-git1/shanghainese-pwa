#!/usr/bin/env node
// 打包成单文件版：阿宝讲上海话.html
// 把样式、全部 JS 模块、台词、音频清单（mp3 以 data URI 内嵌）塞进一个 HTML，
// 双击就能在浏览器里直接打开，不需要本地服务器、不依赖旁边的文件。
// 用法：node scripts/build_single.mjs   （改完台词并重新生成语音后重跑一次）

import { readFileSync, writeFileSync, existsSync, statSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "阿宝讲上海话.html");

// 按依赖从底到顶列出（__require 是懒加载的，顺序其实不敏感，但这样更好读）
const MODULES = [
  "js/keys.js",
  "js/store.js",
  "js/player.js",
  "js/recorder.js",
  "js/chat.js",
  "js/lines.js",
  "data/scenes.js",
  "data/chat.js",
  "data/ui.js",
  "js/parent.js",
  "app.js",
];

function resolveId(fromId, spec) {
  const dir = posix.dirname(fromId);
  let p = posix.normalize(posix.join(dir, spec));
  if (!p.endsWith(".js")) p += ".js";
  return p;
}

function transform(id, src) {
  const exported = [];
  let code = src;

  // import { a, b as c } from "./x.js";
  code = code.replace(/import\s*\{([\s\S]*?)\}\s*from\s*["']([^"']+)["'];?/g, (_, names, spec) => {
    const bind = names
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => s.replace(/\s+as\s+/, ": "))
      .join(", ");
    return `const { ${bind} } = __require("${resolveId(id, spec)}");`;
  });

  // export [async] function NAME
  code = code.replace(/^export\s+(async\s+)?function\s+(\w+)/gm, (_, asyncKw, name) => {
    exported.push(name);
    return `${asyncKw || ""}function ${name}`;
  });

  // export const NAME
  code = code.replace(/^export\s+const\s+(\w+)/gm, (_, name) => {
    exported.push(name);
    return `const ${name}`;
  });

  if (/^\s*export\s/m.test(code) || /^\s*import\s/m.test(code)) {
    throw new Error(`模块 ${id} 里还有没处理到的 import/export 写法`);
  }

  return `__mods[${JSON.stringify(id)}] = function (__exports, __require) {\n${code}\n${exported
    .map((n) => `__exports[${JSON.stringify(n)}] = ${n};`)
    .join("\n")}\n};`;
}

// ---------- 1. 打包 JS ----------
const wrapped = MODULES.map((id) => transform(id, readFileSync(join(ROOT, id), "utf8"))).join("\n\n");
const runtime = `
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
${wrapped}
__require("app.js");
`;

// ---------- 2. 内嵌音频（wav → data URI） ----------
const manifestPath = join(ROOT, "audio", "manifest.json");
const manifest = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, "utf8")) : {};
const inline = {};
let bytes = 0;
let missing = 0;
for (const [key, entry] of Object.entries(manifest)) {
  const rel = entry.vits;
  if (!rel) continue;
  const fp = join(ROOT, rel);
  if (!existsSync(fp)) {
    missing++;
    continue;
  }
  const buf = readFileSync(fp);
  bytes += buf.length;
  const mime = /\.mp3$/i.test(rel) ? "audio/mpeg" : "audio/wav";
  inline[key] = { vits: `data:${mime};base64,${buf.toString("base64")}` };
}
const manifestJson = JSON.stringify(inline).replace(/</g, "\\u003c");

// ---------- 3. 拼 HTML ----------
const css = readFileSync(join(ROOT, "styles.css"), "utf8");
const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover">
  <title>阿宝讲上海话</title>
  <meta name="description" content="给小朋友的上海话情景对话与聊天，双击直接打开，离线可用。">
  <meta name="theme-color" content="#ffe8c2">
  <meta name="mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-title" content="讲上海话">
  <style>
${css}
  </style>
</head>
<body>
  <div id="app" class="app"></div>
  <noscript>请打开 JavaScript 再试一次。</noscript>
  <script>
window.__SHX_MANIFEST__ = ${manifestJson};
${runtime.replace(/<\/script/gi, "<\\/script")}
  </script>
</body>
</html>
`;

writeFileSync(OUT, html, "utf8");
const kb = (n) => (n / 1024).toFixed(0) + " KB";
console.log(`已生成单文件版：${OUT}`);
console.log(`  音频内嵌 ${Object.keys(inline).length} 句，共 ${(bytes / 1048576).toFixed(1)} MB（base64 后约 ${(bytes * 1.34 / 1048576).toFixed(1)} MB）` + (missing ? `，缺失 ${missing} 句` : ""));
console.log(`  HTML 体积：${(statSync(OUT).size / 1048576).toFixed(1)} MB`);
console.log("  双击这个 HTML 即可直接打开，不需要启动服务器。");
