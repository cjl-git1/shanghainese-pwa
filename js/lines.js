// 收集全部台词（与 scripts/check_content.mjs 的口径一致），供预览 / 预取 / 覆盖率统计用
import { lineKey } from "./keys.js";

export function collectLines({ scenes, chatTopics, ui }) {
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
export function itemEntries(item) {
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
export function turnEntries(item, turnIdx) {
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
