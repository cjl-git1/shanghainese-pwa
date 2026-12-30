# -*- coding: utf-8 -*-
"""并发分段下载 CosyVoice2-Wu-SFT（ModelScope 国内较快；失败回退 hf-mirror）到 models/CosyVoice2-Wu-SFT/。

国内单连接约 1MB/s，8 路并发实测约 10MB/s，3.8GB 几分钟下完。支持断点（已完成的分块会跳过）。
用法：python scripts/tts_cosy/download_models_fast.py
"""
import os
import sys
import threading
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", ".."))
OUT = os.environ.get("COSY_MODEL_DIR") or os.path.join(ROOT, "models", "CosyVoice2-Wu-SFT")

FILES = [
    ("CosyVoice2-Wu-SFT/SFT.pt", "llm.pt"),
    ("CosyVoice2/CosyVoice-BlankEN/config.json", "CosyVoice-BlankEN/config.json"),
    ("CosyVoice2/CosyVoice-BlankEN/generation_config.json", "CosyVoice-BlankEN/generation_config.json"),
    ("CosyVoice2/CosyVoice-BlankEN/merges.txt", "CosyVoice-BlankEN/merges.txt"),
    ("CosyVoice2/CosyVoice-BlankEN/model.safetensors", "CosyVoice-BlankEN/model.safetensors"),
    ("CosyVoice2/CosyVoice-BlankEN/tokenizer_config.json", "CosyVoice-BlankEN/tokenizer_config.json"),
    ("CosyVoice2/CosyVoice-BlankEN/vocab.json", "CosyVoice-BlankEN/vocab.json"),
    ("CosyVoice2/campplus.onnx", "campplus.onnx"),
    ("CosyVoice2/cosyvoice2.yaml", "cosyvoice2.yaml"),
    ("CosyVoice2/flow.pt", "flow.pt"),
    ("CosyVoice2/hift.pt", "hift.pt"),
    ("CosyVoice2/speech_tokenizer_v2.onnx", "speech_tokenizer_v2.onnx"),
]
MS = "https://www.modelscope.cn/api/v1/models/ASLP-lab/WenetSpeech-Wu-Speech-Generation/repo?Revision=master&FilePath={path}"
HF = "https://hf-mirror.com/ASLP-lab/WenetSpeech-Wu-Speech-Generation/resolve/main/{path}"

CHUNK = 8 * 1024 * 1024
WORKERS = 8
UA = {"User-Agent": "Mozilla/5.0"}


def total_size(url):
    """返回 (总大小, 支持Range?)。用 Range: bytes=0-0 探测。"""
    req = urllib.request.Request(url, headers={**UA, "Range": "bytes=0-0"})
    with urllib.request.urlopen(req, timeout=30) as r:
        cr = r.headers.get("Content-Range", "")
        if "/" in cr:
            total = int(cr.rsplit("/", 1)[1])
            r.read()
            return total, True
        data = r.read()
        return len(data), False


def fetch_chunk(url, start, end, dest, retries=6):
    if os.path.exists(dest) and os.path.getsize(dest) == end - start + 1:
        return
    for attempt in range(retries):
        try:
            req = urllib.request.Request(url, headers={**UA, "Range": "bytes=%d-%d" % (start, end)})
            with urllib.request.urlopen(req, timeout=60) as r:
                buf = r.read()
            if len(buf) == end - start + 1:
                with open(dest + ".tmp", "wb") as f:
                    f.write(buf)
                os.replace(dest + ".tmp", dest)
                return
            raise RuntimeError("short read %d/%d" % (len(buf), end - start + 1))
        except Exception:
            if attempt == retries - 1:
                raise
            time.sleep(1.5 * (attempt + 1))


def download_one(remote, local, bases):
    dest = os.path.join(OUT, local)
    if os.path.exists(dest) and os.path.getsize(dest) > 0 and not os.path.exists(dest + ".partdir"):
        print("skip", local, os.path.getsize(dest), flush=True)
        return
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    for base in bases:
        url = base.format(path=remote)
        t0 = time.time()
        try:
            total, ranged = total_size(url)
            if not ranged:
                # 小文件或不支持 Range：整文件下
                req = urllib.request.Request(url, headers=UA)
                with urllib.request.urlopen(req, timeout=120) as r, open(dest + ".tmp", "wb") as f:
                    while True:
                        b = r.read(1024 * 1024)
                        if not b:
                            break
                        f.write(b)
                os.replace(dest + ".tmp", dest)
                print("  done %s %.1f KB in %.1fs (%s)" % (local, os.path.getsize(dest) / 1024, time.time() - t0, base.split("/")[2]), flush=True)
                return
            if os.path.exists(dest) and os.path.getsize(dest) == total:
                return
            n = (total + CHUNK - 1) // CHUNK
            partdir = dest + ".partdir"
            os.makedirs(partdir, exist_ok=True)
            todo = []
            for i in range(n):
                s = i * CHUNK
                e = min(total - 1, s + CHUNK - 1)
                fp = os.path.join(partdir, "%05d" % i)
                if not (os.path.exists(fp) and os.path.getsize(fp) == e - s + 1):
                    todo.append((s, e, fp))
            print("  %s: %.1f MB, %d chunks (%d to fetch) from %s" % (local, total / 1e6, n, len(todo), base.split("/")[2]), flush=True)
            done = [0]
            lock = threading.Lock()
            with ThreadPoolExecutor(max_workers=WORKERS) as ex:
                futs = {ex.submit(fetch_chunk, url, s, e, fp): (s, e) for (s, e, fp) in todo}
                last = time.time()
                for fut in as_completed(futs):
                    fut.result()
                    with lock:
                        done[0] += 1
                    if time.time() - last > 10:
                        print("    %s: %d/%d chunks" % (local, done[0], len(todo)), flush=True)
                        last = time.time()
            # 合并
            with open(dest + ".tmp", "wb") as out:
                for i in range(n):
                    fp = os.path.join(partdir, "%05d" % i)
                    with open(fp, "rb") as f:
                        while True:
                            b = f.read(4 * 1024 * 1024)
                            if not b:
                                break
                            out.write(b)
            os.replace(dest + ".tmp", dest)
            for i in range(n):
                os.remove(os.path.join(partdir, "%05d" % i))
            os.rmdir(partdir)
            if os.path.getsize(dest) != total:
                raise RuntimeError("size mismatch %d != %d" % (os.path.getsize(dest), total))
            print("  done %s %.1f MB in %.0fs" % (local, total / 1e6, time.time() - t0), flush=True)
            return
        except Exception as e:
            print("  failed from %s: %s" % (base.split("/")[2], e), flush=True)
            for attempt in range(2):
                time.sleep(2)
    sys.exit("下载失败：" + local)


def main():
    os.makedirs(OUT, exist_ok=True)
    t0 = time.time()
    for remote, local in FILES:
        download_one(remote, local, [MS, HF])
    print("ALL DONE in %.0fs -> %s" % (time.time() - t0, OUT), flush=True)


if __name__ == "__main__":
    main()
