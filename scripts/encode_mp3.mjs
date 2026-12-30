#!/usr/bin/env node
// 把生成的 wav 压成 mp3 并更新 audio/manifest.json（手机弱网加载快的关键）：
//   audio/vits/<key>.wav  → audio/mp3/<key>.mp3        （manifest[key].vits）
//   audio/cosy/<key>.wav  → audio/mp3-cosy/<key>.mp3   （manifest[key].cosy）
// 默认 48kbps 单声道（22.05k/24k 采样），平均每句约 11KB。
// 用法：node scripts/encode_mp3.mjs [--force] [--provider vits|cosy|both] [--bitrate 48]
// 依赖：npm install（@breezystack/lamejs，纯 JS，无需 ffmpeg）

import { readFileSync, writeFileSync, existsSync, mkdirSync, statSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Mp3Encoder } from "@breezystack/lamejs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const force = argv.includes("--force");
const argVal = (name, dflt) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt;
};
const providerArg = argVal("--provider", "both");
const bitrate = Number(argVal("--bitrate", "48"));

const PROVIDERS = {
  vits: { wavDir: join(ROOT, "audio", "vits"), outDir: join(ROOT, "audio", "mp3"), urlBase: "audio/mp3" },
  cosy: { wavDir: join(ROOT, "audio", "cosy"), outDir: join(ROOT, "audio", "mp3-cosy"), urlBase: "audio/mp3-cosy" },
};
const MANIFEST = join(ROOT, "audio", "manifest.json");
const manifest = existsSync(MANIFEST) ? JSON.parse(readFileSync(MANIFEST, "utf8")) : {};
const lines = JSON.parse(readFileSync(join(ROOT, "audio", "lines.json"), "utf8"));
const lineKeys = new Set(lines.map((l) => l.key));

function readWav(fp) {
  const buf = readFileSync(fp);
  if (buf.toString("ascii", 0, 4) !== "RIFF") throw new Error("not wav: " + fp);
  let pos = 12;
  let fmt = null;
  while (pos + 8 <= buf.length) {
    const id = buf.toString("ascii", pos, pos + 4);
    const size = buf.readUInt32LE(pos + 4);
    const body = pos + 8;
    if (id === "fmt ") {
      fmt = {
        audioFormat: buf.readUInt16LE(body),
        channels: buf.readUInt16LE(body + 2),
        sampleRate: buf.readUInt32LE(body + 4),
        bits: buf.readUInt16LE(body + 14),
      };
    } else if (id === "data") {
      if (!fmt || fmt.audioFormat !== 1 || fmt.bits !== 16) throw new Error("only 16-bit PCM wav supported: " + fp);
      const n = Math.floor(size / 2);
      const pcm = new Int16Array(n);
      for (let i = 0; i < n; i++) pcm[i] = buf.readInt16LE(body + i * 2);
      return { pcm, sampleRate: fmt.sampleRate, channels: fmt.channels };
    }
    pos = body + size + (size % 2);
  }
  throw new Error("no data chunk: " + fp);
}

function downmix(pcm, channels) {
  if (channels === 1) return pcm;
  const n = Math.floor(pcm.length / channels);
  const mono = new Int16Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let c = 0; c < channels; c++) s += pcm[i * channels + c];
    mono[i] = Math.max(-32768, Math.min(32767, Math.round(s / channels)));
  }
  return mono;
}

function encodeMp3(pcm, sampleRate, channels) {
  const enc = new Mp3Encoder(channels, sampleRate, bitrate);
  const out = [];
  const block = 1152;
  const mono = downmix(pcm, channels);
  for (let i = 0; i < mono.length; i += block) {
    const b = enc.encodeBuffer(mono.subarray(i, i + block));
    if (b.length) out.push(Buffer.from(b));
  }
  const tail = enc.flush();
  if (tail.length) out.push(Buffer.from(tail));
  return Buffer.concat(out);
}

function processProvider(name) {
  const cfg = PROVIDERS[name];
  mkdirSync(cfg.outDir, { recursive: true });
  const wavs = existsSync(cfg.wavDir) ? readdirSync(cfg.wavDir).filter((f) => f.endsWith(".wav")).sort() : [];
  let done = 0;
  let skipped = 0;
  let failed = 0;
  let bytes = 0;
  let durTotal = 0;
  const haveKeys = new Set();
  for (const f of wavs) {
    const key = f.slice(0, -4);
    if (!lineKeys.has(key)) continue; // 旧台词遗留的 wav 不算
    const wav = join(cfg.wavDir, f);
    const mp3 = join(cfg.outDir, key + ".mp3");
    const url = `${cfg.urlBase}/${key}.mp3`;
    const already = existsSync(mp3) && statSync(mp3).size > 400;
    if (already && !force) {
      manifest[key] = manifest[key] || {};
      manifest[key][name] = url;
      haveKeys.add(key);
      skipped++;
      bytes += statSync(mp3).size;
      continue;
    }
    try {
      const { pcm, sampleRate, channels } = readWav(wav);
      const data = encodeMp3(pcm, sampleRate, channels);
      writeFileSync(mp3, data);
      manifest[key] = manifest[key] || {};
      manifest[key][name] = url;
      haveKeys.add(key);
      done++;
      bytes += data.length;
      durTotal += pcm.length / channels / sampleRate;
    } catch (e) {
      failed++;
      console.warn(`  [${name}] 失败 ${key}: ${e.message}`);
    }
  }
  // manifest 里保留已存在但这次没扫到的（例如 wav 已被清理）
  for (const key of lineKeys) {
    const e = manifest[key];
    if (e && e[name] && !haveKeys.has(key) && existsSync(join(ROOT, e[name])) && statSync(join(ROOT, e[name])).size > 400) {
      haveKeys.add(key);
      bytes += statSync(join(ROOT, e[name])).size;
    } else if (e && e[name] && !haveKeys.has(key)) {
      delete e[name];
    }
  }
  console.log(
    `[${name}] mp3 ${bitrate}kbps 完成：新编码 ${done}，跳过 ${skipped}${failed ? `，失败 ${failed}` : ""}；共 ${haveKeys.size}/${lineKeys.size} 句，${(bytes / 1048576).toFixed(2)} MB` +
      (done ? `（新编码音频 ${durTotal.toFixed(0)} 秒，平均 ${(durTotal / done).toFixed(2)} 秒/句）` : "")
  );
  return haveKeys.size;
}

const providers = providerArg === "both" ? ["vits", "cosy"] : [providerArg];
for (const p of providers) {
  if (!PROVIDERS[p]) throw new Error("unknown provider: " + p);
  processProvider(p);
}
// 只保留当前台词里的 key；两个字段都为空的删掉
for (const key of Object.keys(manifest)) {
  if (!lineKeys.has(key)) {
    delete manifest[key];
    continue;
  }
  const e = manifest[key];
  if (!e.vits && !e.cosy) delete manifest[key];
}
writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2) + "\n", "utf8");
console.log("audio/manifest.json 已更新");
