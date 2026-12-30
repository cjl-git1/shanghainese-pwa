// 家长角落：台词对照试听、语音 A/B、可选「随便聊」本机服务、进度与缓存
import { scenes } from "../data/scenes.js";
import { chatTopics } from "../data/chat.js";
import { ui } from "../data/ui.js";
import { collectLines } from "./lines.js";
import { getSettings, setSetting, resetProgress } from "./store.js";
import { speak as playerSpeak, stopAll as playerStopAll, loadManifest } from "./player.js";
import { pingServer } from "./chat.js";

const VOICE_LABEL = { adult: "大人", abao: "阿宝", child: "囡囡" };

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

export function mountParent(root, { onBack, speak }) {
  let tab = "script";
  const allLines = collectLines({ scenes, chatTopics, ui });

  root.innerHTML = `
    <header class="topbar">
      <button class="icon-btn" id="pBack" aria-label="回首页">🏠</button>
      <h1>家长角落</h1>
      <span style="width:60px"></span>
    </header>
    <div class="tabs" role="tablist">
      <button data-tab="script" role="tab">台词对照</button>
      <button data-tab="voice" role="tab">语音</button>
      <button data-tab="settings" role="tab">设置</button>
    </div>
    <div id="pBody"></div>
  `;
  const body = root.querySelector("#pBody");
  root.querySelector("#pBack").addEventListener("click", () => {
    playerStopAll();
    onBack();
  });
  root.querySelectorAll(".tabs button").forEach((b) => {
    b.addEventListener("click", () => {
      tab = b.dataset.tab;
      playerStopAll();
      render();
    });
  });

  function render() {
    root.querySelectorAll(".tabs button").forEach((b) => b.classList.toggle("on", b.dataset.tab === tab));
    if (tab === "script") renderScript();
    else if (tab === "voice") renderVoice();
    else renderSettings();
  }

  /* ---------- 台词对照 ---------- */
  function renderScript() {
    const group = (title, list) => {
      const rows = list
        .map((l) => {
          return `
            <div class="script-row">
              <div class="txt">
                <div class="sh">${esc(l.sh)}</div>
                <div class="zh"><span class="tag">${VOICE_LABEL[l.voice] || l.voice}</span>${esc(l.zh || "")}</div>
              </div>
              <button class="play" data-k="${esc(l.key)}" data-voice="${esc(l.voice)}" aria-label="试听：${esc(l.sh)}">🔊</button>
            </div>`;
        })
        .join("");
      return `<div class="panel script-group"><h2>${esc(title)}</h2>${rows}</div>`;
    };

    const byKey = new Map(allLines.map((l) => [l.key, l]));
    const sceneLines = [];
    const chatLines = [];
    const uiLines = [];
    const pushDialog = (arr, item) => {
      const pv = item.partner.voice || "adult";
      const add = (voice, obj) => arr.push({ voice, sh: obj.sh, zh: obj.zh, key: keyOf(voice, obj.sh) });
      for (const t of item.turns) {
        add(pv, t.say);
        for (const c of t.choices) {
          add("child", c);
          add(pv, c.reply);
        }
      }
      add("abao", item.finale);
    };
    for (const s of scenes) pushDialog(sceneLines, s);
    for (const s of chatTopics) pushDialog(chatLines, s);
    for (const val of Object.values(ui)) {
      if (Array.isArray(val)) val.forEach((v) => uiLines.push({ voice: v.voice || "abao", sh: v.sh, zh: v.zh, key: keyOf(v.voice || "abao", v.sh) }));
      else uiLines.push({ voice: val.voice || "abao", sh: val.sh, zh: val.zh, key: keyOf(val.voice || "abao", val.sh) });
    }

    body.innerHTML = `
      <div class="panel">
        <p>点 🔊 可以逐句试听。上海话写法遵循《上海话大词典》约定（勿、伐、搿、个、唻、辣海、呒没），有疑问的讲法见 <b>docs/台词对照.md</b> 的核对清单，请长辈过目。</p>
      </div>
      ${group("情景闯关（按顺序）", sceneLines)}
      ${group("搭阿宝讲闲话（按顺序）", chatLines)}
      ${group("界面旁白与表扬语", uiLines)}
    `;
    body.querySelectorAll(".play").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const voice = btn.dataset.voice;
        const l = byKey.get(btn.dataset.k);
        if (!l) return;
        playerStopAll();
        const r = await speak(voice, l.sh, l.zh);
        if (r && r.fallback && tab === "script") flashNote("这句还没有本地音频，正在用浏览器的普通话语音代替。");
      });
    });
  }

  function keyOf(voice, sh) {
    const l = allLines.find((x) => x.voice === voice && x.sh === sh.trim());
    return l ? l.key : "";
  }

  function flashNote(text) {
    const old = body.querySelector(".note-live");
    if (old) old.remove();
    const div = document.createElement("div");
    div.className = "panel note-live";
    div.innerHTML = `<p>${esc(text)}</p>`;
    body.prepend(div);
    setTimeout(() => div.remove(), 4000);
  }

  /* ---------- 语音 ---------- */
  async function renderVoice() {
    const settings = getSettings();
    const manifest = await loadManifest();
    let nVits = 0;
    let nCosy = 0;
    for (const l of allLines) {
      const e = manifest[l.key];
      if (e && e.vits) nVits++;
      if (e && e.cosy) nCosy++;
    }
    const total = allLines.length;
    body.innerHTML = `
      <div class="panel">
        <h2>用哪套上海话语音</h2>
        <div class="row">
          <div class="seg" id="voiceSeg">
            <button data-v="cosy" class="${settings.voice === "cosy" ? "on" : ""}">CosyVoice2-Wu（默认）</button>
            <button data-v="vits" class="${settings.voice === "vits" ? "on" : ""}">VITS（备用）</button>
          </div>
        </div>
        <p>本地音频覆盖：CosyVoice2-Wu <b>${nCosy}/${total}</b> 句；VITS（备用）<b>${nVits}/${total}</b> 句。某句缺所选音色时会先拿另一套本地音频顶上，两套都没有才用浏览器的普通话语音代替。</p>
        <div class="row">
          <button class="small-btn primary" id="testVoice">🔊 试听：侬好，我是阿宝！</button>
        </div>
        <p class="hint">生成 / 补齐音频（免费，本机离线跑，详见 README）：<br>
          <code>scripts\\tts_cosy\\run.cmd</code>（CosyVoice2-Wu，默认音色；无独显时每句约半分钟，可后台跑）<br>
          <code>scripts\\tts_vits\\run.cmd</code>（VITS 备用音色，几分钟跑完）<br>
          最后 <code>node scripts\\encode_mp3.mjs</code> 压 mp3、<code>npm run build</code> 重新打包。
        </p>
      </div>
      <div class="panel">
        <h2>说明</h2>
        <p>· 所有台词音频都是提前生成好（CosyVoice2-Wu，mp3 48kbps）、跟着网页一起发布的，App 运行时<b>不联网、不调任何付费接口</b>，手机装上主屏幕后断网也能玩。<br>
        · 音色区分：CosyVoice 用同一提示音，靠语速区分角色（囡囡偏快、阿宝略快、大人略慢）；VITS 备用音色同理。<br>
        · 换台词后先运行 <code>node scripts/check_content.mjs</code>，再跑生成脚本，最后 <code>node scripts/encode_mp3.mjs</code> 与 <code>npm run build</code>。</p>
      </div>
    `;
    body.querySelectorAll("#voiceSeg button").forEach((b) => {
      b.addEventListener("click", async () => {
        setSetting("voiceTouched", true);
        setSetting("voice", b.dataset.v);
        if (b.dataset.v === "cosy" && nCosy === 0) {
          alert("本机还没有生成 CosyVoice 音频，会用 VITS / 浏览器语音顶上。跑完 scripts\\tts_cosy\\run.cmd 后再切过来。");
        }
        playerStopAll();
        renderVoice();
      });
    });
    body.querySelector("#testVoice").addEventListener("click", async () => {
      playerStopAll();
      const r = await playerSpeak("abao", ui.homeGreeting.sh, ui.homeGreeting.zh);
      if (r.fallback) flashNote("这句还没有本地音频，现在听到的是浏览器普通话语音。请先运行生成脚本。");
    });
  }

  /* ---------- 设置 ---------- */
  function renderSettings() {
    const s = getSettings();
    body.innerHTML = `
      <div class="panel">
        <h2>显示</h2>
        <label class="check"><input type="checkbox" id="showZh" ${s.showZh ? "checked" : ""}> 显示普通话小字（给家长看，孩子不识字可以关掉）</label>
      </div>
      <div class="panel">
        <h2>阿宝随便聊（可选 · 需要家里电脑开着）</h2>
        <p>默认聊天走离线话题树，不需要这个。想让阿宝「随便聊」时由本机大模型现编一句上海话，在电脑上运行 <code>local_server\\start.cmd</code>，再把地址填在下面（同一个 Wi-Fi 下）。</p>
        <div class="row">
          <label class="check"><input type="checkbox" id="chatEnabled" ${s.chatEnabled ? "checked" : ""}> 启用</label>
        </div>
        <div class="row">
          <input type="url" id="chatServer" placeholder="例如 http://192.168.1.10:8765" value="${esc(s.chatServer || "")}" autocomplete="off" spellcheck="false">
          <button class="small-btn" id="testServer">测试连接</button>
        </div>
        <div class="row"><span class="status" id="serverStatus"></span></div>
      </div>
      <div class="panel">
        <h2>进度与缓存</h2>
        <div class="row">
          <button class="small-btn danger" id="resetProgress">重置星星进度</button>
          <button class="small-btn" id="clearCache">清空离线缓存</button>
        </div>
        <p class="hint">进度和设置只保存在这台设备上，没有账号、没有统计、没有广告。</p>
      </div>
      <div class="panel">
        <h2>来源与许可</h2>
        <p class="hint">
          · 上海话音色：CjangCjengh/Shanghainese-TTS（VITS，模型禁止商用，个人自用）；可选 ASLP-lab/WenetSpeech-Wu-Speech-Generation（CosyVoice2-Wu，Apache-2.0）。<br>
          · 用词与写法参考：x-yy-x/WuTalk 沪语词表、《上海话大词典》正字约定（jdhe1120/shanghainese-asr-evals）。<br>
          · 全部台词为自写，仅供家庭学习使用。
        </p>
      </div>
    `;

    body.querySelector("#showZh").addEventListener("change", (e) => setSetting("showZh", e.target.checked));
    body.querySelector("#chatEnabled").addEventListener("change", (e) => setSetting("chatEnabled", e.target.checked));
    const urlInput = body.querySelector("#chatServer");
    urlInput.addEventListener("change", () => setSetting("chatServer", urlInput.value.trim()));
    body.querySelector("#testServer").addEventListener("click", async () => {
      setSetting("chatServer", urlInput.value.trim());
      const st = body.querySelector("#serverStatus");
      st.className = "status";
      st.textContent = "正在连接…";
      const r = await pingServer(urlInput.value);
      if (r.ok) {
        st.className = "status ok";
        st.textContent = `连上啦：语音 ${r.tts ? "就绪" : "不可用"}，大模型 ${r.llm ? "就绪" : "不可用"}`;
      } else {
        st.className = "status bad";
        st.textContent = "连不上。确认电脑上 local_server 已启动、手机和电脑在同一个 Wi-Fi。";
      }
    });
    body.querySelector("#resetProgress").addEventListener("click", () => {
      if (confirm("把全部星星进度清空？")) {
        resetProgress();
        alert("已经清空。");
      }
    });
    body.querySelector("#clearCache").addEventListener("click", async () => {
      if (!("caches" in window)) return;
      if (!confirm("清空离线缓存并重新加载？（星星进度不会丢）")) return;
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => caches.delete(k)));
      location.reload();
    });
  }

  render();
}