# -*- coding: utf-8 -*-
"""把 data/*.js 里的全部台词用免费的上海话 VITS 模型批量合成成 wav。

用法（在项目根目录，或用 scripts\\tts_vits\\run.cmd）：
    .venv-tts\\Scripts\\python.exe scripts\\tts_vits\\gen_vits.py
    ... --force            全部重生成
    ... --only greet       只跑某一关 / 某个话题（id）
    ... --dry              只看覆盖率，不合成

模型：CjangCjengh/Shanghainese-TTS（HF Space，VITS，禁止商用，个人自用）
第一次运行会从 hf-mirror 下载约 160MB 到 models/vits-wu/（已在 .gitignore）。
输入：audio/lines.json（由 node scripts/check_content.mjs 生成）
输出：audio/vits/<key>.wav + 更新 audio/manifest.json
"""
import argparse
import io
import json
import os
import sys
import time
import urllib.parse
import urllib.request
import wave

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", ".."))
DEFAULT_MODEL_DIR = os.path.join(ROOT, "models", "vits-wu")
HF_BASE = "https://hf-mirror.com/spaces/CjangCjengh/Shanghainese-TTS/resolve/main/"

SPACE_FILES = [
    "attentions.py",
    "commons.py",
    "mel_processing.py",
    "models.py",
    "modules.py",
    "transforms.py",
    "utils.py",
    "text/__init__.py",
    "text/cleaners.py",
    "lexicon/zaonhe.json",
    "lexicon/zaonhe.ocd2",
    "model/config.json",
    "model/model.pth",
]

STUB_MONOTONIC = (
    "# 推理用不到 monotonic_align（只在训练时做 MAS 对齐）。\n"
    "def maximum_path(neg_cent, mask):\n"
    "    raise RuntimeError('monotonic_align is training-only')\n"
)

# voice -> (speaker id, length_scale, pitch_factor)
# 注意：这个 VITS 虽然配置写了 2 个说话人，但实测 speaker 1 的音频听不清楚（用吴语 ASR 回听错误率 75%），
# 所以全部角色都用 speaker 0，靠语速 + 变调区分：囡囡偏高偏快，大人角色偏低偏慢。
VOICE_MAP = {
    "abao": (0, 1.0, 1.06),
    "child": (0, 0.98, 1.12),
    "adult": (0, 1.10, 0.90),
}

EXPECTED_SIZES = {
    "model/model.pth": 158882637,
    "lexicon/zaonhe.ocd2": 4095228,
}


def fetch_to(url, dest, timeout=120):
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    tmp = dest + ".part"
    have = os.path.getsize(tmp) if os.path.exists(tmp) else 0
    headers = {"User-Agent": "Mozilla/5.0"}
    if have > 0:
        headers["Range"] = "bytes=%d-" % have
    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=timeout) as r, open(tmp, "ab") as f:
        while True:
            chunk = r.read(1024 * 1024)
            if not chunk:
                break
            f.write(chunk)
    os.replace(tmp, dest)


def file_ok(path, rel):
    if not os.path.exists(path) or os.path.getsize(path) == 0:
        return False
    exp = EXPECTED_SIZES.get(rel)
    if exp and os.path.getsize(path) != exp:
        return False  # 当作没下完，重下
    return True


def ensure_model(model_dir):
    need_download = False
    for rel in SPACE_FILES:
        if not file_ok(os.path.join(model_dir, rel), rel):
            need_download = True
            break
    if need_download:
        print("[模型] 正在下载到 %s（约 160MB，只需一次）..." % model_dir, flush=True)
        for rel in SPACE_FILES:
            dest = os.path.join(model_dir, rel)
            if file_ok(dest, rel):
                continue
            url = HF_BASE + urllib.parse.quote(rel)
            t0 = time.time()
            # 断点续传，失败重试 3 次
            for attempt in range(3):
                try:
                    fetch_to(url, dest, timeout=300)
                    break
                except Exception as e:
                    print("  重试 %s (%s)" % (rel, e), flush=True)
                    time.sleep(2)
            else:
                sys.exit("下载失败：%s" % rel)
            print("  %-28s %8.1f MB  %.1fs" % (rel, os.path.getsize(dest) / 1e6, time.time() - t0), flush=True)
    stub = os.path.join(model_dir, "monotonic_align", "__init__.py")
    os.makedirs(os.path.dirname(stub), exist_ok=True)
    with open(stub, "w", encoding="utf-8") as f:
        f.write(STUB_MONOTONIC)


def load_lines(root, only=None):
    with open(os.path.join(root, "audio", "lines.json"), encoding="utf-8") as f:
        lines = json.load(f)
    if only:
        # --only 按 key 前缀或取出当前与某关相关的句子由 check_content 决定；这里只支持直接给 key
        keys = set(x.strip() for x in only.split(",") if x.strip())
        lines = [l for l in lines if l["key"] in keys]
    return lines


def load_manifest(root):
    path = os.path.join(root, "audio", "manifest.json")
    if os.path.exists(path):
        try:
            with open(path, encoding="utf-8") as f:
                return json.load(f)
        except Exception:
            return {}
    return {}


def save_manifest(root, manifest):
    path = os.path.join(root, "audio", "manifest.json")
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(manifest, f, ensure_ascii=False, indent=2, sort_keys=True)
        f.write("\n")


def pitch_shift(audio, factor):
    """简单的变速变调（线性插值重采样），用于让囡囡的声音更童一点。"""
    if abs(factor - 1.0) < 1e-3:
        return audio
    n_out = max(1, int(len(audio) / factor))
    idx = np.arange(n_out) * factor
    return np.interp(idx, np.arange(len(audio)), audio).astype(np.float32)


def trim_silence(audio, sr, thresh=0.01, pad=0.05):
    """去掉首尾过长静音（VITS 偶尔会留 0.5s 空白）。"""
    if len(audio) == 0:
        return audio
    env = np.abs(audio)
    # 20ms 平滑窗口
    win = max(1, int(sr * 0.02))
    kernel = np.ones(win, dtype=np.float32) / win
    smooth = np.convolve(env, kernel, mode="same")
    idx = np.where(smooth > thresh)[0]
    if len(idx) == 0:
        return audio
    pad_n = int(sr * pad)
    a = max(0, idx[0] - pad_n)
    b = min(len(audio), idx[-1] + pad_n)
    return audio[a:b]


def write_wav(path, audio, sr):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    peak = float(np.max(np.abs(audio))) if len(audio) else 0.0
    if peak > 0.97:
        audio = audio * (0.97 / peak)
    # 5ms 淡入淡出，避免爆音
    fade = min(int(sr * 0.005), len(audio) // 2)
    if fade > 0:
        ramp = np.linspace(0.0, 1.0, fade, dtype=np.float32)
        audio = audio.copy()
        audio[:fade] *= ramp
        audio[-fade:] *= ramp[::-1]
    pcm = np.clip(audio * 32767.0, -32768, 32767).astype(np.int16)
    with wave.open(path, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(sr)
        w.writeframes(pcm.tobytes())


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--force", action="store_true", help="已存在的音频也重新生成")
    ap.add_argument("--only", default="", help="只生成这些 key（逗号分隔）")
    ap.add_argument("--dry", action="store_true", help="只看覆盖率，不合成")
    ap.add_argument("--model-dir", default=os.environ.get("VITS_MODEL_DIR", DEFAULT_MODEL_DIR))
    ap.add_argument("--threads", type=int, default=0)
    args = ap.parse_args()
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

    model_dir = os.path.abspath(args.model_dir)
    lines = load_lines(ROOT, args.only)
    manifest = load_manifest(ROOT)
    out_dir = os.path.join(ROOT, "audio", "vits")

    todo = []
    have = 0
    for l in lines:
        p = os.path.join(out_dir, l["key"] + ".wav")
        if os.path.exists(p) and os.path.getsize(p) > 1000 and not args.force:
            manifest.setdefault(l["key"], {})["vits"] = "audio/vits/%s.wav" % l["key"]
            have += 1
        else:
            todo.append(l)

    if args.dry:
        print("台词 %d 句，已有 %d 句，待生成 %d 句" % (len(lines), have, len(todo)))
        for l in todo[:10]:
            print("  待生成:", l["key"], l["voice"], l["sh"])
        return
    if not todo:
        save_manifest(ROOT, manifest)
        print("全部 %d 句都已有音频，无需生成（--force 可全部重生成）。" % len(lines))
        return

    ensure_model(model_dir)

    # 模型代码用相对路径找 lexicon/zaonhe.json，所以切到模型目录再导入
    os.chdir(model_dir)
    sys.path.insert(0, model_dir)

    import torch

    torch.set_num_threads(args.threads or min(os.cpu_count() or 4, 16))
    from models import SynthesizerTrn
    from text import text_to_sequence
    from text.cleaners import shanghainese_cleaners
    import commons

    with open(os.path.join(model_dir, "model", "config.json"), encoding="utf-8") as f:
        hps = json.load(f)
    symbols = hps["symbols"]
    net = SynthesizerTrn(
        len(symbols),
        hps["data"]["filter_length"] // 2 + 1,
        hps["train"]["segment_size"] // hps["data"]["hop_length"],
        n_speakers=hps["data"]["n_speakers"],
        **hps["model"],
    )
    sd = torch.load(os.path.join(model_dir, "model", "model.pth"), map_location="cpu", weights_only=True)
    state = sd.get("model", sd)
    net.load_state_dict(state)
    net.eval()
    sr = int(hps["data"]["sampling_rate"])
    add_blank = bool(hps["data"].get("add_blank", True))
    print("[模型] 加载完成：%s，%d 个说话人，%d Hz，CPU 线程 %d" % (model_dir, hps["data"]["n_speakers"], sr, torch.get_num_threads()), flush=True)

    t_all = time.time()
    ok = 0
    for n, l in enumerate(todo, 1):
        text = l["sh"]
        voice = l["voice"] if l["voice"] in VOICE_MAP else "abao"
        sid, length_scale, pitch = VOICE_MAP[voice]
        t0 = time.time()
        try:
            ipa = shanghainese_cleaners(text)
            seq = text_to_sequence(ipa, symbols, [])
            if add_blank:
                seq = commons.intersperse(seq, 0)
            if not seq:
                print("  [跳过] IPA 为空：%s" % text, flush=True)
                continue
            x = torch.LongTensor(seq).unsqueeze(0)
            x_len = torch.LongTensor([len(seq)])
            with torch.no_grad():
                audio = net.infer(
                    x,
                    x_len,
                    sid=torch.LongTensor([sid]),
                    noise_scale=0.667,
                    noise_scale_w=0.8,
                    length_scale=length_scale,
                )[0][0, 0]
            audio = audio.detach().cpu().float().numpy()
            audio = pitch_shift(audio, pitch)
            audio = trim_silence(audio, sr)
            write_wav(os.path.join(out_dir, l["key"] + ".wav"), audio, sr)
            manifest.setdefault(l["key"], {})["vits"] = "audio/vits/%s.wav" % l["key"]
            ok += 1
            dur = len(audio) / sr
            ipa_safe = ipa.encode("ascii", "backslashreplace").decode("ascii")
            print("  [%3d/%3d] %s %-5s %4.1fs 生成 %5.2fs  %s  | IPA: %s" % (
                n, len(todo), l["key"], voice, time.time() - t0, dur, text, ipa_safe[:70]), flush=True)
        except Exception as e:
            print("  [失败] %s %s -> %s: %s" % (l["key"], text, type(e).__name__, e), flush=True)

    save_manifest(ROOT, manifest)
    print("\n完成：新生成 %d 句，用时 %.1fs；audio/manifest.json 已更新。" % (ok, time.time() - t_all))


if __name__ == "__main__":
    main()
