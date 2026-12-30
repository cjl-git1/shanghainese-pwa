# -*- coding: utf-8 -*-
"""用 CosyVoice2-Wu-SFT（零样本，Apache-2.0）批量合成上海话台词 → audio/cosy/<key>.wav。

前置（都免费）：
  1. 模型：models/CosyVoice2-Wu-SFT（scripts\\tts_cosy\\download_models_fast.py，约 3.8GB）
  2. 推理代码：models/CosyVoice（FunAudioLLM/CosyVoice）+ models/CosyVoice/third_party/Matcha-TTS（shivammehta25/Matcha-TTS）
  3. 环境：.venv-cosy（py -3.12，装 torch/torchaudio CPU、onnxruntime、openai-whisper、transformers、diffusers、
     conformer、einops、hyperpyyaml、omegaconf、inflect、modelscope、librosa、soundfile、hydra-core、lightning、
     x-transformers、tiktoken、pyarrow、pyworld、matplotlib、rootutils）
  4. 提示音：models/prompts/prompt.wav（scripts 首次运行会自动从 WuTalk 下载）

用法：
    .venv-cosy\\Scripts\\python.exe scripts\\tts_cosy\\gen_cosy.py
    ... --force            已有也重生成
    ... --only <key,key>
    ... --shard 0/2        只跑第 0 份（共 2 份），可开多个进程并行（本机 14 核 20 线程，建议 2 个进程 × 10 线程）
    ... --threads 10
    ... --dry              只看还差多少句

说明：本机没有独立显卡，纯 CPU 每句约 24–37 秒（RTF 8–15），211 句约 1.5–2 小时；建议后台挂着跑。
输出 wav 24kHz；跑完后 `node scripts\\encode_mp3.mjs` 会把 audio/cosy/*.wav 压成 mp3 并写入 manifest 的 cosy 字段。
参考：x-yy-x/WuTalk 的 app/tts_service/gen_demo.py、tts_service.py。
"""
import argparse
import json
import os
import sys
import time
import urllib.request
import wave

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", ".."))
MODEL_DIR = os.environ.get("COSY_MODEL_DIR") or os.path.join(ROOT, "models", "CosyVoice2-Wu-SFT")
COSY_REPO = os.environ.get("COSYVOICE_DIR") or os.path.join(ROOT, "models", "CosyVoice")
OUT_DIR = os.path.join(ROOT, "audio", "cosy")

PROMPT_WAV_URL = "https://api.github.com/repos/x-yy-x/WuTalk/contents/data/tts_prompt/prompt.wav"
PROMPT_TEXT = "最少辰光阿拉是做撒呃喃，有钞票就是到银行里保本保息。"

# voice -> 语速倍率（CosyVoice 的 speed：>1 更快更高，<1 更慢更低）；提示音统一用 prompt.wav
VOICE_SPEED = {"abao": 1.05, "child": 1.12, "adult": 0.95}


def prompt_path():
    d = os.path.join(ROOT, "models", "prompts")
    os.makedirs(d, exist_ok=True)
    p = os.path.join(d, "prompt.wav")
    if not os.path.exists(p) or os.path.getsize(p) < 10000:
        req = urllib.request.Request(PROMPT_WAV_URL, headers={"User-Agent": "Mozilla/5.0", "Accept": "application/vnd.github.raw"})
        with urllib.request.urlopen(req, timeout=60) as r, open(p, "wb") as f:
            f.write(r.read())
    return p


def save_wav(path, audio, sr):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    audio = np.asarray(audio, dtype=np.float32).reshape(-1)
    peak = float(np.max(np.abs(audio))) if len(audio) else 0.0
    if peak > 0.97:
        audio = audio * (0.97 / peak)
    pcm = np.clip(audio * 32767.0, -32768, 32767).astype(np.int16)
    with open(path + ".tmp", "wb") as f:  # 先写临时文件，避免半截文件被当成已完成
        with wave.open(f, "wb") as w:
            w.setnchannels(1)
            w.setsampwidth(2)
            w.setframerate(int(sr))
            w.writeframes(pcm.tobytes())
    os.replace(path + ".tmp", path)


def patch_torchaudio():
    # torchaudio>=2.9 在 Windows 上 load() 走 torchcodec；改用 soundfile 读，和 WuTalk 一样的补丁
    import torch
    import torchaudio
    import soundfile as sf

    def _ta_load(uri, *args, **kwargs):
        data, sr = sf.read(str(uri), dtype="float32", always_2d=True)
        return torch.from_numpy(data.T.copy()), sr

    torchaudio.load = _ta_load


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--force", action="store_true")
    ap.add_argument("--only", default="", help="只生成这些 key（逗号分隔）")
    ap.add_argument("--shard", default="0/1", help="只跑第 i 份（共 n 份），如 0/2")
    ap.add_argument("--threads", type=int, default=10)
    ap.add_argument("--dry", action="store_true")
    ap.add_argument("--model-dir", default=MODEL_DIR)
    args = ap.parse_args()
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

    with open(os.path.join(ROOT, "audio", "lines.json"), encoding="utf-8") as f:
        lines = json.load(f)
    if args.only:
        keys = set(x.strip() for x in args.only.split(",") if x.strip())
        lines = [l for l in lines if l["key"] in keys]
    si, sn = (int(x) for x in args.shard.split("/"))
    lines = [l for i, l in enumerate(lines) if i % sn == si]

    todo = []
    for l in lines:
        p = os.path.join(OUT_DIR, l["key"] + ".wav")
        if os.path.exists(p) and os.path.getsize(p) > 1000 and not args.force:
            continue
        todo.append(l)
    print("[shard %d/%d] 本份 %d 句，已有 %d，待生成 %d" % (si, sn, len(lines), len(lines) - len(todo), len(todo)), flush=True)
    if args.dry or not todo:
        return

    if not os.path.isdir(COSY_REPO):
        sys.exit("缺 models/CosyVoice：git clone --depth 1 https://github.com/FunAudioLLM/CosyVoice.git models/CosyVoice")
    sys.path.insert(0, os.path.join(COSY_REPO, "third_party", "Matcha-TTS"))
    sys.path.insert(0, COSY_REPO)
    os.chdir(COSY_REPO)

    try:
        import torch

        patch_torchaudio()
        torch.set_num_threads(args.threads)
        from cosyvoice.cli.cosyvoice import CosyVoice2
    except Exception as e:
        sys.exit("无法导入 CosyVoice2（%s）。请检查 models/CosyVoice 与 .venv-cosy 依赖。" % e)

    t0 = time.time()
    print("[模型] 加载 %s（CPU，%d 线程）..." % (args.model_dir, args.threads), flush=True)
    cv = CosyVoice2(args.model_dir, load_jit=False, load_trt=False, load_vllm=False, fp16=False)
    sr = cv.sample_rate
    pwav = prompt_path()
    print("[模型] 就绪 %.1fs，采样率 %d" % (time.time() - t0, sr), flush=True)

    t_all = time.time()
    ok = fail = 0
    for n, l in enumerate(todo, 1):
        voice = l["voice"] if l["voice"] in VOICE_SPEED else "abao"
        speed = VOICE_SPEED[voice]
        t1 = time.time()
        try:
            chunks = []
            for j in cv.inference_zero_shot(l["sh"], PROMPT_TEXT, pwav, stream=False, speed=speed):
                sp = j["tts_speech"]
                if hasattr(sp, "detach"):
                    sp = sp.detach().cpu().numpy()
                chunks.append(np.asarray(sp, dtype=np.float32).reshape(-1))
            if not chunks:
                raise RuntimeError("no audio")
            audio = np.concatenate(chunks)
            save_wav(os.path.join(OUT_DIR, l["key"] + ".wav"), audio, sr)
            ok += 1
            dur = len(audio) / sr
            dt = time.time() - t1
            print("  [%d/%d] %s %-5s 生成 %.1fs  音频 %.2fs  %s  (elapsed %.0fs)" % (
                n, len(todo), l["key"], voice, dt, dur, l["sh"], time.time() - t_all), flush=True)
        except Exception as e:
            fail += 1
            print("  [失败] %s %s -> %s: %s" % (l["key"], l["sh"], type(e).__name__, e), flush=True)

    print("\n[shard %d/%d] 完成：成功 %d，失败 %d，用时 %.0fs" % (si, sn, ok, fail, time.time() - t_all), flush=True)


if __name__ == "__main__":
    main()
