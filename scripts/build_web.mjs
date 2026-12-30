#!/usr/bin/env node
// 打包线上用的 app.bundle.js：把 app.js + js/*.js + data/*.js 合成 1 个普通脚本，
// 首屏 JS 请求从 11 个减到 1 个（手机弱网下少 10 次往返，也不怕某个模块单独加载失败）。
// 用法：node scripts/build_web.mjs

import { writeFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { bundle } from "./lib/bundle.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "app.bundle.js");
const code = bundle(ROOT);
writeFileSync(OUT, code, "utf8");
const kb = (n) => (n / 1024).toFixed(1) + " KB";
console.log(`已生成 app.bundle.js：${kb(statSync(OUT).size)}（gzip 后约 ${kb(Buffer.byteLength(code) * 0.3)}）`);
