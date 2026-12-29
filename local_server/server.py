# -*- coding: utf-8 -*-
"""可选「阿宝随便聊」本机服务（只用 Python 标准库 + 本机已有的 VITS 环境）。

作用：让 App 的聊天模式在离线话题树之外，多一个「阿宝现编一句上海话」的选项。
  - POST /chat   {topic, child, turns} → {sh, zh, audio?}
      1) 把孩子的选择发给本机的 OpenAI 兼容大模型（llama.cpp server / Ollama / LM Studio 都行），
         要求只回一个 JSON：{"sh": "不超过 12 个字的上海话", "zh": "普通话对照"}
      2) 用本机 VITS 把 sh 合成 wav（可选），返回 audio 地址
  - GET /health  → {ok, llm, tts}
  - GET /audio/<name>.wav

启动（在项目根目录）：
    .venv-tts\\Scripts\\python.exe local_server\\server.py --llm http://127.0.0.1:8080/v1
然后在 App「家长角落 → 设置」里填电脑的局域网地址，例如 http://192.168.1.10:8765 。

大模型任选其一（都免费、本机跑）：
  · llama.cpp：llama-server -m qwen2.5-3b-instruct-q4_k_m.gguf --port 8080 --host 127.0.0.1
  · Ollama：ollama serve 后 --llm http://127.0.0.1:11434/v1 --model qwen2.5:3b
没开大模型时服务照样能起，/health 会显示 llm:false，App 自动落回离线话题树。
"""
import argparse
import hashlib
import json
import os
import re
import sys
import threading
import time
import urllib.error
import urllib.request
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, ".."))
OUT_DIR = os.path.join(HERE, "out")
os.makedirs(OUT_DIR, exist_ok=True)

SYSTEM_PROMPT = """你是上海小囡「阿宝」，正在和一个 3 岁的小朋友讲上海话。
规则：
1. 只用上海话日常口语回一句，最多 12 个字，简单、亲切、具体，适合幼儿。
   小朋友可能上海话、普通话混着讲，或者干脆讲普通话——你都听得懂，但不管小朋友讲啥，你只讲上海话，不在回复里夹普通话。
2. 用字遵循《上海话大词典》约定：勿(不)、伐(疑问)、搿(这)、个(的)、唻(了)、呒没(没有)、辣海(在)、小囡、欢喜、白相、困觉。
3. 不出现任何吓人、暴力、成人或危险内容；孩子说不开心时先安慰。
4. 只输出一个 JSON 对象，不要解释：{"sh":"上海话","zh":"对应的普通话"}"""


def fnv_key(voice, text):
    """与网页端 js/keys.js 的 FNV-1a 32 位一致，方便复用已有音频缓存。"""
    h = 0x811C9DC5
    for b in ("%s|%s" % (voice, text)).encode("utf-8"):
        h ^= b
        h = (h * 0x01000193) & 0xFFFFFFFF
    return "%08x" % h


class VitsEngine:
    """进程内 VITS 合成（懒加载）。模型不在就禁用。"""

    def __init__(self, model_dir):
        self.model_dir = model_dir
        self.ready = False
        self.error = ""
        self.lock = threading.Lock()
        self.net = None
        self.sr = 22050

    def load(self):
        try:
            if not os.path.exists(os.path.join(self.model_dir, "model", "model.pth")):
                self.error = "VITS 模型不存在：%s（先运行 scripts/tts_vits/run.cmd）" % self.model_dir
                return
            sys.path.insert(0, os.path.join(ROOT, "scripts", "tts_vits"))
            import gen_vits as gv  # 复用模型下载/映射/工具函数
            gv.ensure_model(self.model_dir)
            gv_stub = os.path.join(self.model_dir, "monotonic_align", "__init__.py")
            if not os.path.exists(gv_stub):
                raise RuntimeError("monotonic_align stub missing")
            os.chdir(self.model_dir)
            sys.path.insert(0, self.model_dir)
            import torch
            from models import SynthesizerTrn
            from text import text_to_sequence
            from text.cleaners import shanghainese_cleaners
            import commons

            torch.set_num_threads(max(1, min(os.cpu_count() or 4, 8)))
            with open(os.path.join(self.model_dir, "model", "config.json"), encoding="utf-8") as f:
                hps = json.load(f)
            net = SynthesizerTrn(
                len(hps["symbols"]),
                hps["data"]["filter_length"] // 2 + 1,
                hps["train"]["segment_size"] // hps["data"]["hop_length"],
                n_speakers=hps["data"]["n_speakers"],
                **hps["model"],
            )
            sd = torch.load(os.path.join(self.model_dir, "model", "model.pth"), map_location="cpu", weights_only=True)
            net.load_state_dict(sd.get("model", sd))
            net.eval()
            self._torch = torch
            self._tts = (SynthesizerTrn, text_to_sequence, shanghainese_cleaners, commons, hps)
            self.net = net
            self.sr = int(hps["data"]["sampling_rate"])
            self.ready = True
        except Exception as e:  # noqa
            self.error = "%s: %s" % (type(e).__name__, e)

    def synth(self, text, voice="abao"):
        """返回 wav 文件名（已存在则直接复用）；失败抛异常。"""
        if not self.ready:
            raise RuntimeError(self.error or "tts not ready")
        sys.path.insert(0, os.path.join(ROOT, "scripts", "tts_vits"))
        import gen_vits as gv

        voice = voice if voice in gv.VOICE_MAP else "abao"
        name = fnv_key(voice, text) + ".wav"
        path = os.path.join(OUT_DIR, name)
        if os.path.exists(path) and os.path.getsize(path) > 1000:
            return name
        sid, length_scale, pitch = gv.VOICE_MAP[voice]
        SynthesizerTrn, text_to_sequence, cleaner, commons, hps = self._tts
        torch = self._torch
        with self.lock:
            ipa = cleaner(text)
            seq = text_to_sequence(ipa, hps["symbols"], [])
            if hps["data"].get("add_blank", True):
                seq = commons.intersperse(seq, 0)
            if not seq:
                raise RuntimeError("empty phoneme sequence")
            x = torch.LongTensor(seq).unsqueeze(0)
            with torch.no_grad():
                audio = self.net.infer(
                    x, torch.LongTensor([len(seq)]), sid=torch.LongTensor([sid]),
                    noise_scale=0.667, noise_scale_w=0.8, length_scale=length_scale,
                )[0][0, 0].detach().cpu().float().numpy()
            audio = gv.trim_silence(gv.pitch_shift(audio, pitch), self.sr)
            gv.write_wav(path, audio, self.sr)
        return name


def llm_available(base):
    if not base:
        return False
    try:
        with urllib.request.urlopen(base.rstrip("/") + "/models", timeout=1.5) as r:
            return r.status == 200
    except Exception:
        return False


def ask_llm(base, model, topic, child, turns):
    url = base.rstrip("/") + "/chat/completions"
    body = {
        "model": model or "local",
        "temperature": 0.8,
        "max_tokens": 120,
        "messages": [
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": "话题：%s；已经聊了 %s 轮；小朋友刚才说：「%s」。请回一句。" % (topic, turns, child)},
        ],
    }
    req = urllib.request.Request(url, data=json.dumps(body).encode("utf-8"), headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=25) as r:
        data = json.loads(r.read().decode("utf-8"))
    content = data["choices"][0]["message"]["content"]
    m = re.search(r"\{.*\}", content, re.S)
    if not m:
        return None
    obj = json.loads(m.group(0))
    sh = str(obj.get("sh", "")).strip().strip("。！？!?，,")
    zh = str(obj.get("zh", "")).strip()
    if not sh or len(sh) > 24:
        return None
    return {"sh": sh + ("！" if len(sh) <= 10 else "。"), "zh": zh}


class Handler(BaseHTTPRequestHandler):
    server_version = "AbaoLocal/1.0"
    cfg = {"llm": "", "model": "", "tts": None}

    def log_message(self, fmt, *args):
        sys.stderr.write("[%s] %s\n" % (time.strftime("%H:%M:%S"), fmt % args))

    def _cors(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")

    def _json(self, code, obj):
        raw = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self._cors()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors()
        self.end_headers()

    def do_GET(self):
        path = self.path.split("?")[0]
        if path == "/health":
            tts = self.cfg["tts"]
            self._json(200, {"ok": True, "llm": llm_available(self.cfg["llm"]), "tts": bool(tts and tts.ready)})
            return
        if path.startswith("/audio/") and path.endswith(".wav"):
            name = os.path.basename(path)
            if not re.fullmatch(r"[0-9a-f]{8}\.wav", name):
                self._json(404, {"error": "not found"})
                return
            fp = os.path.join(OUT_DIR, name)
            if not os.path.exists(fp):
                self._json(404, {"error": "not found"})
                return
            with open(fp, "rb") as f:
                raw = f.read()
            self.send_response(200)
            self._cors()
            self.send_header("Content-Type", "audio/wav")
            self.send_header("Cache-Control", "public, max-age=86400")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)
            return
        self._json(404, {"error": "not found"})

    def do_POST(self):
        path = self.path.split("?")[0]
        if path != "/chat":
            self._json(404, {"error": "not found"})
            return
        try:
            n = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(min(n, 8192))
            req = json.loads(raw.decode("utf-8") or "{}")
        except Exception as e:
            self._json(400, {"error": "bad json: %s (len=%s, ctype=%s)" % (e, self.headers.get("Content-Length"), self.headers.get("Content-Type"))})
            return
        topic = str(req.get("topic", ""))[:40]
        child = str(req.get("child", ""))[:80]
        turns = int(req.get("turns", 1) or 1)
        if not child:
            self._json(400, {"error": "missing child"})
            return
        try:
            reply = ask_llm(self.cfg["llm"], self.cfg["model"], topic, child, turns)
        except Exception as e:
            self._json(502, {"error": "llm: %s" % e})
            return
        if not reply:
            self._json(502, {"error": "llm gave no usable reply"})
            return
        out = {"sh": reply["sh"], "zh": reply["zh"], "audio": ""}
        tts = self.cfg["tts"]
        if tts and tts.ready:
            try:
                name = tts.synth(reply["sh"], "abao")
                out["audio"] = "/audio/" + name
            except Exception as e:
                out["tts_error"] = str(e)
        self._json(200, out)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--host", default="0.0.0.0")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--llm", default=os.environ.get("LLM_BASE", "http://127.0.0.1:8080/v1"))
    ap.add_argument("--model", default=os.environ.get("LLM_MODEL", "local"))
    ap.add_argument("--no-tts", action="store_true")
    args = ap.parse_args()

    tts = None
    if not args.no_tts:
        tts = VitsEngine(os.path.join(ROOT, "models", "vits-wu"))
        tts.load()
        print("TTS:", "就绪" if tts.ready else "不可用（%s）" % tts.error, flush=True)
    Handler.cfg = {"llm": args.llm, "model": args.model, "tts": tts}
    srv = ThreadingHTTPServer((args.host, args.port), Handler)
    print("阿宝本机服务已启动：http://%s:%d （health: /health）" % (args.host, args.port), flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
