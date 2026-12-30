#!/usr/bin/env node
// 台词内容校验 + 生成 audio/lines.json（给 TTS 生成脚本用）+ 生成 docs/台词对照.md（给家长核对）
// 用法：node scripts/check_content.mjs

import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { scenes } from "../data/scenes.js";
import { chatTopics } from "../data/chat.js";
import { ui } from "../data/ui.js";
import { lineKey } from "../js/keys.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const errors = [];
const warnings = [];
const lines = new Map(); // key -> { key, voice, sh, zh }

// 上海话写法黑名单：这些字不该出现在台词里（用错普通话字 / 写法不统一）
const BAD_CHARS = ["弗", "这", "那", "不", "吗", "的", "睡"];
const BAD_WORDS = ["睡觉"];

function checkLine(where, obj, voice) {
  if (!obj || typeof obj !== "object") {
    errors.push(`${where}: 缺失台词对象`);
    return;
  }
  for (const f of ["sh", "zh"]) {
    if (typeof obj[f] !== "string" || !obj[f].trim()) errors.push(`${where}: 缺少 ${f}`);
  }
  if (typeof obj.sh === "string") {
    for (const c of BAD_CHARS) {
      if (obj.sh.includes(c)) warnings.push(`${where}: 上海话里出现「${c}」→ ${obj.sh}`);
    }
    for (const w of BAD_WORDS) {
      if (obj.sh.includes(w)) warnings.push(`${where}: 上海话里出现「${w}」→ ${obj.sh}`);
    }
    if (/[\u4e00-\u9fff]/.test(obj.sh) === false) errors.push(`${where}: sh 里没有汉字 → ${obj.sh}`);
    if (obj.sh.length > 22) warnings.push(`${where}: 句子偏长（${obj.sh.length} 字），3 岁孩子可能听不完 → ${obj.sh}`);
  }
  const key = lineKey(voice, obj.sh.trim());
  const prev = lines.get(key);
  if (prev && (prev.sh !== obj.sh.trim() || prev.voice !== voice)) {
    errors.push(`${where}: 哈希冲突 ${key}（${prev.sh} vs ${obj.sh}）`);
  } else if (!prev) {
    lines.set(key, { key, voice, sh: obj.sh.trim(), zh: obj.zh.trim() });
  }
  return key;
}

// ---- 结构校验 ----
function checkDialogList(list, kind) {
  const ids = new Set();
  for (const item of list) {
    const tag = `${kind}:${item.id}`;
    if (!item.id) errors.push(`${kind}: 缺少 id`);
    if (ids.has(item.id)) errors.push(`${tag}: id 重复`);
    ids.add(item.id);
    for (const f of ["title", "emoji", "intro"]) {
      if (!item[f]) errors.push(`${tag}: 缺少 ${f}`);
    }
    const p = item.partner || {};
    if (!p.name || !p.emoji || !["adult", "abao"].includes(p.voice)) {
      errors.push(`${tag}: partner 需有 name/emoji/voice(adult|abao)`);
    }
    const pv = p.voice || "adult";
    if (!Array.isArray(item.turns) || item.turns.length < 3) {
      errors.push(`${tag}: turns 至少 3 轮`);
      continue;
    }
    item.turns.forEach((turn, ti) => {
      const tw = `${tag}.turn${ti + 1}`;
      checkLine(`${tw}.say`, turn.say, pv);
      if (!Array.isArray(turn.choices) || turn.choices.length !== 2) {
        errors.push(`${tw}: 必须有 2 个选项`);
        return;
      }
      const emojis = new Set();
      turn.choices.forEach((c, ci) => {
        const cw = `${tw}.choice${ci + 1}`;
        if (!c.emoji) errors.push(`${cw}: 缺少 emoji`);
        if (emojis.has(c.emoji)) errors.push(`${cw}: 同一轮两个选项 emoji 重复（孩子分不清）`);
        emojis.add(c.emoji);
        checkLine(`${cw}.sh`, c, "child");
        checkLine(`${cw}.reply`, c.reply, pv);
      });
    });
    checkLine(`${tag}.finale`, item.finale, "abao");
  }
  return ids;
}

const sceneIds = checkDialogList(scenes, "scene");
const chatIds = checkDialogList(chatTopics, "chat");
for (const id of chatIds) if (sceneIds.has(id)) errors.push(`id 重复：${id}`);

// UI 台词
for (const [name, val] of Object.entries(ui)) {
  if (Array.isArray(val)) val.forEach((v, i) => checkLine(`ui.${name}[${i}]`, v, v.voice || "abao"));
  else checkLine(`ui.${name}`, val, val.voice || "abao");
}
if (scenes.length !== 6) errors.push(`应有 6 关，实际 ${scenes.length}`);
if (chatTopics.length !== 5) errors.push(`应有 5 个聊天话题，实际 ${chatTopics.length}`);

// ---- 音频覆盖 ----
const manifestPath = join(ROOT, "audio", "manifest.json");
const manifest = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, "utf8")) : {};
const byVoice = { adult: 0, abao: 0, child: 0 };
const missingByVoice = { adult: 0, abao: 0, child: 0 };
let covered = 0;
let coveredVits = 0;
let coveredCosy = 0;
for (const l of lines.values()) {
  byVoice[l.voice] = (byVoice[l.voice] || 0) + 1;
  const m = manifest[l.key] || {};
  if (m.vits && existsSync(join(ROOT, m.vits))) coveredVits++;
  if (m.cosy && existsSync(join(ROOT, m.cosy))) coveredCosy++;
  if ((m.cosy && existsSync(join(ROOT, m.cosy))) || (m.vits && existsSync(join(ROOT, m.vits)))) covered++;
  else missingByVoice[l.voice] = (missingByVoice[l.voice] || 0) + 1;
}

// ---- 产出 audio/lines.json ----
mkdirSync(join(ROOT, "audio"), { recursive: true });
const list = [...lines.values()];
writeFileSync(
  join(ROOT, "audio", "lines.json"),
  JSON.stringify(list, null, 2) + "\n",
  "utf8"
);

// ---- 产出 docs/台词对照.md ----
function mdTable(list, kindLabel) {
  const out = [];
  for (const item of list) {
    out.push(`### ${item.emoji} ${item.title}（\`${item.id}\`，${kindLabel}）`);
    out.push(`> ${item.intro}`);
    out.push("");
    out.push(`| 轮 | 说的人 | 上海话 | 普通话对照 |`);
    out.push(`|---|---|---|---|`);
    item.turns.forEach((turn, ti) => {
      out.push(`| ${ti + 1} | ${item.partner.name} | ${turn.say.sh} | ${turn.say.zh} |`);
      turn.choices.forEach((c) => {
        out.push(`| ${ti + 1} | 囡囡 ${c.emoji} | ${c.sh} | ${c.zh} |`);
        out.push(`| ${ti + 1} | ${item.partner.name} | ${c.reply.sh} | ${c.reply.zh} |`);
      });
    });
    out.push(`| 完 | 阿宝 ⭐ | ${item.finale.sh} | ${item.finale.zh} |`);
    out.push("");
  }
  return out.join("\n");
}

const docs = [];
docs.push("# 台词对照表（请长辈过目）");
docs.push("");
docs.push("> 由 `node scripts/check_content.mjs` 自动生成，请勿手改；改台词请改 `data/*.js` 后重跑。");
docs.push("> 写法约定：勿（不）、伐（只作疑问助词）、搿（这）、个（的）、唻（了）、辣海（在）、呒没（没有）、几钿（多少钱）、困觉（睡觉）。");
docs.push("> 语音：默认 CosyVoice2-Wu；VITS 为备用。");
docs.push("");
docs.push("## 一、重点核对清单（有争议或容易讲错的讲法）");
docs.push("");
docs.push("| 台词 | 普通话 | 想请长辈确认的点 |");
docs.push("|---|---|---|");
docs.push("| 阿婆，侬早！ | 阿婆，您早！ | 「侬早」是否自然；上海话「早上好」会不会更常说「侬早」 |");
docs.push("| 拨侬挑只大个 | 给你挑个大的 | 「拨（给）」vs「畀」；量词「只」 |");
docs.push("| 就搿眼 / 还要点啥伐 | — | 未采用「搿眼」，改说「还要点啥伐」是否顺口 |");
docs.push("| 一共五块洋钿 | 一共五块钱 | 「洋钿」现在老人家是否还常说，还是直接说「块」 |");
docs.push("| 青菜搭小排 | 青菜和小排 | 「搭」表「和」；「小排」是否为本地叫法 |");
docs.push("| 吃勿落唻 | 吃不下了 | 「吃勿落」是否地道 |");
docs.push("| 汏手 / 汏浴 | 洗手 / 洗澡 | 「汏手」还是「洗手」更常说；「汏浴」是否地道 |");
docs.push("| 当心跌跤 | 小心摔跤 | 「跌跤」是否本地讲法 |");
docs.push("| 牙齿刷好唻伐？ | 牙齿刷好了吗？ | 问句助词用「伐」 |");
docs.push("| 困觉 / 睏觉 | 睡觉 | 采用「困觉」（与参考词表一致），是否要写作「睏觉」 |");
docs.push("| 开心煞唻 / 笑唻 | 开心死了 / 笑了 | 程度补语「煞」 |");
docs.push("| 拉钩钩 | 拉钩 | 上海话里是否直接说「拉钩钩」 |");
docs.push("| 甜咪咪 / 香喷喷 / 胖乎乎 | — | 叠词是否自然 |");
docs.push("");
docs.push("## 二、情景闯关（6 关）");
docs.push("");
docs.push(mdTable(scenes, "闯关"));
docs.push("## 三、搭阿宝讲闲话（5 个话题）");
docs.push("");
docs.push(mdTable(chatTopics, "聊天"));
docs.push("## 四、界面旁白与表扬语");
docs.push("");
for (const [name, val] of Object.entries(ui)) {
  if (Array.isArray(val)) {
    val.forEach((v) => docs.push(`- ${v.sh} —— ${v.zh}`));
  } else {
    docs.push(`- ${val.sh} —— ${val.zh}（${name}）`);
  }
}
docs.push("");
mkdirSync(join(ROOT, "docs"), { recursive: true });
writeFileSync(join(ROOT, "docs", "台词对照.md"), docs.join("\n"), "utf8");

// ---- 报告 ----
console.log(`台词总数（去重后）：${list.length}（adult ${byVoice.adult} / abao ${byVoice.abao} / child ${byVoice.child}）`);
console.log(`音频覆盖：CosyVoice ${coveredCosy}/${list.length}（默认）｜VITS ${coveredVits}/${list.length}（备用）｜至少有一套 ${covered}/${list.length}`);
if (covered < list.length) {
  console.log(`  两套都没有：adult ${missingByVoice.adult} / abao ${missingByVoice.abao} / child ${missingByVoice.child}（运行 scripts/tts_cosy 或 scripts/tts_vits，再 node scripts/encode_mp3.mjs）`);
}
if (warnings.length) {
  console.log(`\n提醒（${warnings.length}）：`);
  for (const w of warnings) console.log("  - " + w);
}
if (errors.length) {
  console.error(`\n错误（${errors.length}）：`);
  for (const e of errors) console.error("  ✗ " + e);
  process.exit(1);
}
console.log("\n✓ 内容校验通过，已写出 audio/lines.json 与 docs/台词对照.md");