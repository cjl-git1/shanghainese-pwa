# -*- coding: utf-8 -*-
"""可选自检：用免费的吴语 ASR 模型（sherpa-onnx Conformer-U2pp-Wu int8）把生成的音频听写回来，
和原台词比对字符错误率，确认「音频里念的确实是这句上海话」而不是乱码/静音。

准备（一次性）：
    .venv-tts\\Scripts\\python.exe -m pip install sherpa-onnx
    下载 model.int8.onnx + tokens.txt 到 models/asr-wu/
    （https://hf-mirror.com/csukuangfj2/sherpa-onnx-wenetspeech-wu-u2pp-conformer-ctc-zh-int8-2026-02-03）
用法：
    .venv-tts\\Scripts\\python.exe scripts\\verify_audio_asr.py [--provider vits] [--show 12]
"""
import argparse
import difflib
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, ".."))
ASR_DIR = os.path.join(ROOT, "models", "asr-wu")


def norm(s):
    """去掉标点 + 折叠常见书写变体（便于看「听对了没有」，不是官方评分）。"""
    s = re.sub(r"[，。！？、,.!?；;：:\s“”\"'（）()]", "", s)
    table = str.maketrans({"个": "个", "的": "个", "唻": "了", "嘞": "了", "呒": "没", "勿": "勿", "弗": "勿", "搿": "这", "迭": "这", "辣": "在"})
    return s.translate(table)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--provider", default="vits")
    ap.add_argument("--show", type=int, default=12)
    args = ap.parse_args()
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
    try:
        import sherpa_onnx
    except Exception as e:
        sys.exit("缺少 sherpa-onnx：%s" % e)
    model = os.path.join(ASR_DIR, "model.int8.onnx")
    tokens = os.path.join(ASR_DIR, "tokens.txt")
    if not (os.path.exists(model) and os.path.exists(tokens)):
        sys.exit("缺模型文件：%s" % ASR_DIR)
    rec = sherpa_onnx.OfflineRecognizer.from_wenet_ctc(
        model=model, tokens=tokens, num_threads=min(os.cpu_count() or 4, 8),
        sample_rate=16000, feature_dim=80, decoding_method="greedy_search",
    )
    import wave
    import numpy as np

    def read_16k(path):
        w = wave.open(path, "rb")
        sr = w.getframerate()
        x = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float32) / 32768.0
        w.close()
        if sr != 16000:
            n = int(len(x) * 16000 / sr)
            x = np.interp(np.arange(n) * (sr / 16000.0), np.arange(len(x)), x).astype(np.float32)
        return x
    lines = json.load(open(os.path.join(ROOT, "audio", "lines.json"), encoding="utf-8"))
    tot_ref = tot_err = exact = 0
    worst = []
    for l in lines:
        wav = os.path.join(ROOT, "audio", args.provider, l["key"] + ".wav")
        if not os.path.exists(wav):
            continue
        st = rec.create_stream()
        st.accept_waveform(16000, read_16k(wav))
        rec.decode_stream(st)
        hyp = st.result.text.strip()
        ref = norm(l["sh"])
        got = norm(hyp)
        sm = difflib.SequenceMatcher(None, ref, got, autojunk=False)
        dist = sum(b[2] - b[1] for b in sm.get_opcodes() if b[0] != "equal")
        tot_ref += len(ref)
        tot_err += dist
        if dist == 0:
            exact += 1
        else:
            worst.append((dist / max(1, len(ref)), l["key"], l["voice"], l["sh"], hyp))
        print("  %s %-5s %-52s -> %s" % (l["key"], l["voice"], l["sh"], hyp))
    worst.sort(reverse=True)
    print("\n=== 汇总（%s）===" % args.provider)
    print("逐字一致 %d/%d 句；归一化后字符错误率 %.1f%%（错 %d / 共 %d 字）" % (exact, exact + len(worst), 100.0 * tot_err / max(1, tot_ref), tot_err, tot_ref))
    print("差异最大的几句（仅供参考，ASR 自身对 3 岁式短句/语气词也会听错）：")
    for r in worst[: args.show]:
        print("  %.0f%%  %s %-5s %s  ->  ASR: %s" % (100 * r[0], r[1], r[2], r[3], r[4]))


if __name__ == "__main__":
    main()
