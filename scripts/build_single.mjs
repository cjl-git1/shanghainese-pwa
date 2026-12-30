#!/usr/bin/env node
// 打包成单文件版：阿宝讲上海话.html
// 把样式、全部 JS、台词、音频（mp3 以 data URI 内嵌）塞进一个 HTML，
// 双击就能在浏览器里直接打开，不需要本地服务器、不依赖旁边的文件。
// 每句优先内嵌 CosyVoice 音频，没有则用 VITS 音频。
// 用法：node scripts/build_single.mjs   （改完台词/重新生成语音后重跑一次）

import { readFileSync, writeFileSync, existsSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { bundle } from "./lib/bundle.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "阿宝讲上海话.html");

// ---------- 1. 打包 JS ----------
const runtime = bundle(ROOT);

// ---------- 2. 内嵌音频（优先 cosy，其次 vits） ----------
const manifestPath = join(ROOT, "audio", "manifest.json");
const manifest = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, "utf8")) : {};
const inline = {};
let bytes = 0;
let nCosy = 0;
let nVits = 0;
let missing = 0;
for (const [key, entry] of Object.entries(manifest)) {
  const rel = entry.cosy || entry.vits;
  if (!rel) continue;
  const fp = join(ROOT, rel);
  if (!existsSync(fp)) {
    missing++;
    continue;
  }
  const buf = readFileSync(fp);
  bytes += buf.length;
  if (entry.cosy && rel === entry.cosy) nCosy++;
  else nVits++;
  const mime = /\.mp3$/i.test(rel) ? "audio/mpeg" : "audio/wav";
  // 每句只存一份 data URI（3MB 音频 × base64 ≈ 4MB）；页面里再同时挂到 cosy / vits 两个名字下
  inline[key] = `data:${mime};base64,${buf.toString("base64")}`;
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
window.__SHX_MANIFEST__ = (function () {
  var r = ${manifestJson}, o = {};
  for (var k in r) o[k] = { cosy: r[k], vits: r[k] };
  return o;
})();
${runtime.replace(/<\/script/gi, "<\\/script")}
  </script>
</body>
</html>
`;

writeFileSync(OUT, html, "utf8");
console.log(`已生成单文件版：${OUT}`);
console.log(`  音频内嵌 ${Object.keys(inline).length} 句（CosyVoice ${nCosy} / VITS ${nVits}），共 ${(bytes / 1048576).toFixed(2)} MB` + (missing ? `，缺失 ${missing} 句` : ""));
console.log(`  HTML 体积：${(statSync(OUT).size / 1048576).toFixed(2)} MB`);
console.log("  双击这个 HTML 即可直接打开，不需要启动服务器。");
