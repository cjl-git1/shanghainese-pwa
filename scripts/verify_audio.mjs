#!/usr/bin/env node
// 全量音频体检：逐句确认「台词清单 → manifest → 文件 → 手机浏览器真能解码播放」整条链路没断。
// 在 headless Chrome 里用 Web Audio 的 decodeAudioData 把每一句 mp3 真的解一遍，
// 统计时长、响度（抓静音/空文件）、体积；同时检查 manifest 有没有缺句、孤儿条目。
// 用法：node scripts/verify_audio.mjs --base http://127.0.0.1:8000 [--require cosy]

import { launch } from "./lib/cdp.mjs";

const argv = process.argv.slice(2);
const argVal = (name, dflt) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt;
};
const BASE = argVal("--base", "http://127.0.0.1:8000").replace(/\/?$/, "/");
const requireProvider = argVal("--require", "");
const onlyProvider = argVal("--provider", ""); // 只解码某一套（线上网络慢时只查默认那套）

const lines = await (await fetch(BASE + "audio/lines.json", { cache: "no-store" })).json();
const manifest = await (await fetch(BASE + "audio/manifest.json", { cache: "no-store" })).json();

// ---------- 清单完整性 ----------
const lineKeys = new Set(lines.map((l) => l.key));
const missing = [];
const orphan = Object.keys(manifest).filter((k) => !lineKeys.has(k));
const jobs = []; // {key, provider, url}
for (const l of lines) {
  const e = manifest[l.key] || {};
  if (!e.cosy && !e.vits) missing.push(l.key + " (" + l.sh + ")");
  for (const prov of ["cosy", "vits"]) {
    if (onlyProvider && prov !== onlyProvider) continue;
    if (e[prov]) jobs.push({ key: l.key, provider: prov, url: e[prov], sh: l.sh });
  }
}
console.log(`台词 ${lines.length} 句；manifest 条目 ${Object.keys(manifest).length}；缺失 ${missing.length}；孤儿条目 ${orphan.length}；待解码音频 ${jobs.length} 个`);
if (missing.length) console.log("  缺失示例：" + missing.slice(0, 10).join(" / "));
if (orphan.length) console.log("  孤儿 key：" + orphan.slice(0, 10).join(", "));
if (requireProvider) {
  const noReq = lines.filter((l) => !(manifest[l.key] || {})[requireProvider]);
  console.log(`要求 ${requireProvider} 覆盖：${lines.length - noReq.length}/${lines.length}` + (noReq.length ? `（缺 ${noReq.length}：${noReq.slice(0, 6).map((l) => l.sh).join(" / ")}…）` : ""));
  if (noReq.length) process.exitCode = 1;
}

const browser = await launch({ width: 390, height: 844 });
await browser.goto(BASE, { waitMs: 800 });
const raw = await browser.evaluate(`
  const jobs = ${JSON.stringify(jobs).replace(/</g, "\\u003c")};
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  const out = [];
  for (const j of jobs) {
    try {
      const t0 = performance.now();
      const res = await fetch(j.url);
      if (!res.ok) throw new Error("HTTP " + res.status);
      const buf = await res.arrayBuffer();
      const nbytes = buf.byteLength;
      const audio = await ctx.decodeAudioData(buf);
      const d = audio.getChannelData(0);
      let peak = 0, sum = 0;
      for (let i = 0; i < d.length; i += 4) { const v = d[i]; const a = v < 0 ? -v : v; if (a > peak) peak = a; sum += v * v; }
      const rms = Math.sqrt(sum / Math.ceil(d.length / 4));
      out.push({ key: j.key, provider: j.provider, ok: true, dur: audio.duration, sr: audio.sampleRate, rms, peak, bytes: nbytes, ms: Math.round(performance.now() - t0), sh: j.sh, url: j.url });
    } catch (e) {
      out.push({ key: j.key, provider: j.provider, ok: false, err: String(e && e.message || e), sh: j.sh, url: j.url });
    }
  }
  return JSON.stringify(out);
`, { timeout: 300000 });

const results = typeof raw === "string" ? JSON.parse(raw) : [];
console.log(`浏览器解码完成 ${results.length}/${jobs.length}`);
for (const prov of ["cosy", "vits"]) {
  const rs = results.filter((r) => r.provider === prov);
  if (!rs.length) continue;
  const ok = rs.filter((r) => r.ok);
  const bad = rs.filter((r) => !r.ok);
  const durs = ok.map((r) => r.dur).sort((a, b) => a - b);
  const bytes = ok.reduce((a, r) => a + r.bytes, 0);
  const silent = ok.filter((r) => r.rms < 0.004);
  const tooShort = ok.filter((r) => r.dur < 0.3);
  const tooLong = ok.filter((r) => r.dur > 8);
  const clipped = ok.filter((r) => r.peak > 0.999);
  const avg = durs.length ? durs.reduce((a, b) => a + b, 0) / durs.length : 0;
  console.log(
    `\n[${prov}] 成功解码 ${ok.length}/${rs.length}，共 ${(bytes / 1048576).toFixed(2)} MB，平均 ${(bytes / Math.max(1, ok.length) / 1024).toFixed(1)} KB/句；` +
      `时长 平均 ${avg.toFixed(2)}s，最短 ${durs[0]?.toFixed(2) || "-"}s，最长 ${durs[durs.length - 1]?.toFixed(2) || "-"}s，总 ${durs.reduce((a, b) => a + b, 0).toFixed(0)}s`
  );
  console.log(`  静音(<0.004) ${silent.length}；过短(<0.3s) ${tooShort.length}；过长(>8s) ${tooLong.length}；削波(peak≈1) ${clipped.length}`);
  for (const r of bad.slice(0, 10)) console.log(`  ✗ 解码失败 ${r.key} ${r.sh} ${r.url} → ${r.err}`);
  for (const r of tooShort.slice(0, 10)) console.log(`  ! 过短 ${r.key} ${r.dur.toFixed(2)}s rms=${r.rms.toFixed(3)} ${r.sh}`);
  for (const r of tooLong.slice(0, 10)) console.log(`  ! 过长 ${r.key} ${r.dur.toFixed(2)}s ${r.sh}`);
  for (const r of silent.slice(0, 10)) console.log(`  ! 静音 ${r.key} rms=${r.rms.toFixed(4)} ${r.sh}`);
  if (bad.length || silent.length || tooShort.length || tooLong.length) process.exitCode = 1;
}

const badReqs = browser.requests.filter((r) => r.failed || (r.status && !r.ok));
if (badReqs.length) {
  console.log(`\n网络失败 ${badReqs.length} 个：`);
  for (const r of badReqs.slice(0, 10)) console.log(`  ✗ ${r.status || "ERR"} ${r.url}`);
  process.exitCode = 1;
}
if (browser.pageErrors.length) {
  console.log(`\n页面异常 ${browser.pageErrors.length} 条：` + browser.pageErrors.slice(0, 5).join(" | "));
  process.exitCode = 1;
}
if (missing.length || orphan.length) process.exitCode = 1;
console.log(`\n结果：${process.exitCode ? "有问题 ✗" : "全部通过 ✓"}`);
await browser.close();
