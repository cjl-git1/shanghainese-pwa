# -*- coding: utf-8 -*-
"""可选高保真：用 CosyVoice2-Wu-SFT（零样本，Apache-2.0）批量合成上海话台词 → audio/cosy/<key>.wav。

前置（都免费）：
  1. 下载模型：.venv-cosy\\Scripts\\python.exe scripts\\tts_cosy\\download_models.py   （约 3.8GB）
  2. 准备上游推理代码：git clone https://github.com/FunAudioLLM/CosyVoice 到 models/CosyVoice
     并装好依赖（torch、torchaudio、soundfile、onnxruntime、conformer、hydra-core、omegaconf、
     lightning、transformers、diffusers、HyperPyYAML、inflect、librosa 等，见该仓库 requirements.txt）。
  3. 运行：.venv-cosy\\Scripts\\python.exe scripts\\tts_cosy\\gen_cosy.py [--only key1,key2] [--force]

说明：本机没有独立显卡时纯 CPU 非常慢（每句可能要几十秒到几分钟），适合睡前挂着跑。
参考：x-yy-x/WuTalk 的 app/tts_service/gen_demo.py、tts_service.py（RTX 4060 上每句约 10 秒）。
生成的音频与 VITS 版同构，运行后到 App「家长角落 → 语音」切到 CosyVoice 即可。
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
sys.path.insert(0, os.path.join(COSY_REPO, "third_party", "Matcha-TTS"))
sys.path.insert(0, COSY_REPO)

PROMPT_WAV_URL = "https://api.github.com/repos/x-yy-x/WuTalk/contents/data/tts_prompt/prompt.wav"
PROMPT_TEXT = "最少辰光阿拉是做撒呃喃，有钞票就是到银行里保本保息。"
# voice -> (提示音文件名, 语速倍率)；提示音相同靠语速区分。想要更多音色可把 WenetSpeech-Wu-Bench 的 27 条提示音放进 models/prompts/ 后在这里改文件名。
VOICE_PROMPT = {
    "abao": ("prompt.wav", 1.08),
    "child": ("prompt.wav", 1.12),
    "adult": ("prompt.wav", 0.98),
}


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
    with wave.open(path, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(int(sr))
        w.writeframes(pcm.tobytes())


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--force", action="store_true")
    ap.add_argument("--only", default="", help="只生成这些 key（逗号分隔）")
    ap.add_argument("--model-dir", default=MODEL_DIR)
    args = ap.parse_args()

    with open(os.path.join(ROOT, "audio", "lines.json"), encoding="utf-8") as f:
        lines = json.load(f)
    if args.only:
        keys = set(x.strip() for x in args.only.split(",") if x.strip())
        lines = [l for l in lines if l["key"] in keys]

    man_path = os.path.join(ROOT, "audio", "manifest.json")
    manifest = {}
    if os.path.exists(man_path):
        with open(man_path, encoding="utf-8") as f:
            manifest = json.load(f)

    out_dir = os.path.join(ROOT, "audio", "cosy")
    todo = []
    for l in lines:
        p = os.path.join(out_dir, l["key"] + ".wav")
        if os.path.exists(p) and os.path.getsize(p) > 1000 and not args.force:
            manifest.setdefault(l["key"], {})["cosy"] = "audio/cosy/%s.wav" % l["key"]
        else:
            todo.append(l)
    if not todo:
        with open(man_path, "w", encoding="utf-8") as f:
            json.dump(manifest, f, ensure_ascii=False, indent=2, sort_keys=True)
            f.write("\n")
        print("全部 %d 句都已有 CosyVoice 音频。" % len(lines))
        return

    try:
        import torch
        from cosyvoice.cli.cosyvoice import CosyVoice2
    except Exception as e:
        sys.exit("无法导入 CosyVoice2（%s）。请先按文件头注释准备 models/CosyVoice 与依赖。" % e)

    torch.set_num_threads(max(1, min(os.cpu_count() or 4, 16)))
    print("[模型] 加载 %s（CPU，可能较慢）..." % args.model_dir, flush=True)
    cv = CosyVoice2(args.model_dir, load_jit=False, load_trt=False, load_vllm=False, fp16=False)
    sr = cv.sample_rate
    pwav = prompt_path()
    print("[模型] 就绪，采样率 %d；待生成 %d 句" % (sr, len(todo)), flush=True)

    t_all = time.time()
    ok = 0
    for n, l in enumerate(todo, 1):
        voice = l["voice"] if l["voice"] in VOICE_PROMPT else "abao"
        wav_name, speed = VOICE_PROMPT[voice]
        wav_file = os.path.join(ROOT, "models", "prompts", wav_name)
        if not os.path.exists(wav_file):
            wav_file = pwav
        t0 = time.time()
        try:
            chunks = []
            for j in cv.inference_zero_shot(l["sh"], PROMPT_TEXT, wav_file, stream=False, speed=speed):
                sp = j["tts_speech"]
                if hasattr(sp, "detach"):
                    sp = sp.detach().cpu().numpy()
                chunks.append(np.asarray(sp, dtype=np.float32).reshape(-1))
            if not chunks:
                print("  [跳过] 没有音频：%s" % l["sh"], flush=True)
                continue
            audio = np.concatenate(chunks)
            save_wav(os.path.join(out_dir, l["key"] + ".wav"), audio, sr)
            manifest.setdefault(l["key"], {})["cosy"] = "audio/cosy/%s.wav" % l["key"]
            ok += 1
            print("  [%3d/%3d] %s %-5s %5.1fs 生成 %4.1fs  %s" % (n, len(todo), l["key"], voice, time.time() - t0, len(audio) / sr, l["sh"]), flush=True)
        except Exception as e:
            print("  [失败] %s %s -> %s: %s" % (l["key"], l["sh"], type(e).__name__, e), flush=True)
        # 每句都落盘 manifest，中途停掉也不丢进度
        with open(man_path, "w", encoding="utf-8") as f:
            json.dump(manifest, f, ensure_ascii=False, indent=2, sort_keys=True)
            f.write("\n")

    print("\n完成：新生成 %d 句，用时 %.1fs。" % (ok, time.time() - t_all))


if __name__ == "__main__":
    main()
