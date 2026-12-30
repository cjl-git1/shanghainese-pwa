// 极简打包器：把 app.js + js/*.js + data/*.js 合成一段普通（非 module）脚本。
// 被 scripts/build_web.mjs（线上用 app.bundle.js）和 scripts/build_single.mjs（单文件版）共用。
import { readFileSync } from "node:fs";
import { join, posix } from "node:path";

// 按依赖从底到顶列出（__require 是懒加载的，顺序不敏感）
export const MODULES = [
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

export function resolveId(fromId, spec) {
  const dir = posix.dirname(fromId);
  let p = posix.normalize(posix.join(dir, spec));
  if (!p.endsWith(".js")) p += ".js";
  return p;
}

export function transform(id, src) {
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

/** 生成可以直接 <script src> 的普通脚本（IIFE，不污染全局，只暴露 __SHX_BOOTED__ 标记） */
export function bundle(root) {
  const wrapped = MODULES.map((id) => transform(id, readFileSync(join(root, id), "utf8"))).join("\n\n");
  return `/* 阿宝讲上海话 —— 由 scripts/build_web.mjs 从源码自动打包，请勿直接修改；改源码后重跑 npm run build */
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
${wrapped}
__require("app.js");
})();
`;
}
