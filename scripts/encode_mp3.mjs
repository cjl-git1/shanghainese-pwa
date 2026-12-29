#!/usr/bin/env node
// 把 audio/vits/*.wav 压成 audio/mp3/*.mp3（64kbps 单声道，体积约为 wav 的 1/5），
// 并把 audio/manifest.json 里的 vits 指向 mp3 —— 手机在慢网络下加载快很多。
// 用法：node scripts/encode_mp3.mjs [--force]
// 依赖：npm install（会装 @breezystack/lamejs，纯 JS，无需 ffmpeg）

import { readFileSync, writeFileSync, existsSync, mkdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Mp3Encoder } from "@breezystack/lamejs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const force = process.argv.includes("--force");
const WAV_DIR = join(ROOT, "audio", "vits");
const MP3_DIR = join(ROOT, "audio", "mp3");
const MANIFEST = join(ROOT, "audio", "manifest.json");
mkdirSync(MP3_DIR, { recursive: true });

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

function encodeMp3(pcm, sampleRate, channels) {
  const enc = new Mp3Encoder(channels, sampleRate, 64);
  const out = [];
  const block = 1152;
  const mono = channels === 1 ? pcm : downmix(pcm, channels);
  for (let i = 0; i < mono.length; i += block) {
    const chunk = mono.subarray(i, i + block);
    const b = enc.encodeBuffer(chunk);
    if (b.length) out.push(Buffer.from(b));
  }
  const tail = enc.flush();
  if (tail.length) out.push(Buffer.from(tail));
  return Buffer.concat(out);
}

function downmix(pcm, channels) {
  const n = Math.floor(pcm.length / channels);
  const mono = new Int16Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let c = 0; c < channels; c++) s += pcm[i * channels + c];
    mono[i] = Math.max(-32768, Math.min(32767, Math.round(s / channels)));
  }
  return mono;
}

const manifest = existsSync(MANIFEST) ? JSON.parse(readFileSync(MANIFEST, "utf8")) : {};
let done = 0;
let skipped = 0;
let bytes = 0;
let totalDur = 0;
for (const key of Object.keys(manifest).sort()) {
  const wav = join(WAV_DIR, key + ".wav");
  const mp3 = join(MP3_DIR, key + ".mp3");
  const entry = manifest[key];
  const alreadyMp3 = entry.vits === `audio/mp3/${key}.mp3` && existsSync(mp3) && statSync(mp3).size > 500;
  if (alreadyMp3 && !force) {
    skipped++;
    bytes += statSync(mp3).size;
    continue;
  }
  if (!existsSync(wav)) {
    // 没有 wav 源文件（比如干净 clone 后只跑了 mp3）：保留现状
    skipped++;
    if (existsSync(mp3)) bytes += statSync(mp3).size;
    console.warn("跳过（没有 wav 源文件）：", key);
    continue;
  }
  const { pcm, sampleRate, channels } = readWav(wav);
  const data = encodeMp3(pcm, sampleRate, channels);
  writeFileSync(mp3, data);
  entry.vits = `audio/mp3/${key}.mp3`;
  done++;
  bytes += data.length;
  totalDur += pcm.length / channels / sampleRate;
}
writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2) + "\n", "utf8");
console.log(`mp3 编码完成：新编码 ${done} 句，跳过 ${skipped} 句；audio/mp3 共 ${(bytes / 1048576).toFixed(2)} MB` + (done ? `，新编码音频 ${totalDur.toFixed(0)} 秒` : ""));
console.log("audio/manifest.json 已更新（vits → audio/mp3/…）");
