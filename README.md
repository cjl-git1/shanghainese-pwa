# 阿宝讲上海话

给 3 岁多小朋友的上海话对话软件：**情景对话闯关** + **搭阿宝讲闲话**，手机和电脑都能用。

> 在线版（手机 / 电脑浏览器直接打开）：<https://cjl-git1.github.io/shanghainese-pwa/> ｜ 代码仓库：<https://github.com/cjl-git1/shanghainese-pwa>

- **不花钱**：语音全部用免费的上海话开源模型在本机提前生成成音频文件，跟着网页一起发布。App 运行时**不调用任何付费接口、不需要 key**。
- **离线可用**：PWA，装到手机主屏幕后断网也能玩（音频听过的会缓存，第 1 关首次进入即预取）。
- **为不识字的孩子设计**：全靠大图和声音；每轮 2 个图卡选项，点图卡就算回答；文字只给家长看。
- **不打击发音**：不做语音识别打分。角色每说一句都有「🎤 跟阿宝念」——录 5 秒自己的声音再回放，孩子自己听、自己比。
- **只用上海话回**：阿宝和所有角色只说上海话；孩子用普通话、上海话或者混着讲都没关系（跟读录音不挑口音，不打分、不纠正）。可选的「随便聊」也在提示词里写死：不管小朋友讲普通话还是沪普混说，听懂了也只回上海话。
- **可控**：6 个生活场景闯关 + 5 个聊天话题，台词固定、长辈可过目；「随便聊」是可选加装项，连不上自动落回离线话题树。
- 无账号、无统计、无广告、无外链。

---

## 一点五、最简单：双击打开（单文件版）

直接双击项目根目录的 **`阿宝讲上海话.html`** 就能用——样式、代码、台词、211 句上海话音频（mp3）全部内嵌在这一个文件里（约 4.3MB），不需要启动服务器、不需要联网，双击后默认浏览器就打开。

- 改完台词或重新生成语音后，跑一次 `node scripts\build_single.mjs` 重新打包（`scripts\tts_vits\run.cmd` 会自动帮你跑）。
- 单文件版里跟读录音在部分浏览器（file:// 下）可能不可用，按钮会自动隐藏；麦克风跟读和 PWA 离线安装请用下面的服务器版 / GitHub Pages 版。
- 如果双击后打开的是记事本/编辑器而不是浏览器，说明系统没把 .html 关联到浏览器：右键 → 打开方式 → 选 Edge/Chrome。

## 一、服务器版：电脑本地跑（完整功能，含跟读与 PWA）

```powershell
cd C:\Users\78779\Desktop\ccc\shanghainese
python -m http.server 8000
```

浏览器打开 <http://127.0.0.1:8000>。此时如果还没生成语音，会自动用浏览器的普通话语音顶着（能用，但听不到上海话）。

## 二、生成上海话语音（免费，本机离线跑）

台词都在 `data/scenes.js`、`data/chat.js`、`data/ui.js`。改完台词先生成清单与对照表，再跑语音：

```powershell
node scripts\check_content.mjs          # 校验台词 + 写 audio/lines.json + docs/台词对照.md
scripts\tts_vits\run.cmd                # 首次会自动建 .venv-tts、装依赖、下载模型（约 160MB）
```

- `run.cmd` 之后会调用 `scripts\tts_vits\gen_vits.py`：从 `audio/lines.json` 读全部台词，用
  [CjangCjengh/Shanghainese-TTS](https://huggingface.co/spaces/CjangCjengh/Shanghainese-TTS) 的 VITS 上海话模型（汉字/词 → 吴语拼音 → IPA → 语音）合成到 `audio/vits/<key>.wav`；接着 `node scripts\encode_mp3.mjs` 把它们压成 `audio/mp3/<key>.mp3`（64kbps，约 3.1MB，比 wav 小 5 倍，手机加载快很多），并把 `audio/manifest.json` 指向 mp3。
- 已有音频会自动跳过；`--force` 全部重生成；`--only <key>` 只生成某几句；`--dry` 只看覆盖率。
- 两个说话人分别给「阿宝 / 囡囡」和「大人角色」，囡囡再升一点调，区分得更清楚。
- 手动准备环境（脚本已内置，供参考）：
  ```powershell
  py -3.12 -m venv .venv-tts
  .venv-tts\Scripts\python.exe -m pip install -i https://pypi.tuna.tsinghua.edu.cn/simple numpy cn2an opencc-python-reimplemented torch
  ```
- 模型文件在 `models/vits-wu/`、wav 源文件在 `audio/vits/`（都在 gitignore 里，不入库）；仓库提交 `audio/mp3/*.mp3` 和 `audio/manifest.json`，手机才听得到。压 mp3 需要先在项目根目录 `npm install`（装纯 JS 的 `@breezystack/lamejs`，不用 ffmpeg）。
- ⚠️ 该 VITS 模型页声明**禁止商用**；这里是家庭自用，没问题。若想换音色/更高保真，见下节。

### 可选：CosyVoice2-Wu（更高保真，慢）

[ASLP-lab/WenetSpeech-Wu-Speech-Generation](https://huggingface.co/ASLP-lab/WenetSpeech-Wu-Speech-Generation) 的 `CosyVoice2-Wu-SFT`（Apache-2.0，约 3.8GB，零样本）。本机没有独立显卡，纯 CPU 每句可能要几十秒到几分钟，只适合挂着过夜跑。

```powershell
.venv-cosy\Scripts\python.exe scripts\tts_cosy\download_models.py   # 下载模型到 models/CosyVoice2-Wu-SFT
# 另需 git clone https://github.com/FunAudioLLM/CosyVoice models/CosyVoice 并装好其依赖，详见 scripts\tts_cosy\gen_cosy.py 文件头
.venv-cosy\Scripts\python.exe scripts\tts_cosy\gen_cosy.py --only <key>
```

生成到 `audio/cosy/<key>.wav`，前端不用改；先只跑几句，到「家长角落 → 语音」切到 CosyVoice 试听对比，再决定要不要整批跑。

> 想只用 CosyVoice 而不跑 VITS：同样先 `node scripts\check_content.mjs`，再跑 `gen_cosy.py`；没有 VITS 音频时覆盖率会显示 0，但切到 CosyVoice 仍可正常播放。

## 三、可选：「阿宝随便聊」（本机大模型，免费）

默认聊天是 5 个离线话题树，已经够 3 岁孩子玩。想的话可以加一个「阿宝现编一句上海话」：

1. 本机跑一个 OpenAI 兼容的大模型服务，例如 [llama.cpp](https://github.com/ggml-org/llama.cpp) 的 `llama-server -m qwen2.5-3b-instruct-q4_k_m.gguf --port 8080 --host 127.0.0.1`（或 Ollama：`ollama serve`，`--llm http://127.0.0.1:11434/v1 --model qwen2.5:3b`）。
2. 启动本机服务（用 VITS 的 `.venv-tts` 环境，顺便带上本机语音合成）：
   ```powershell
   local_server\start.cmd --llm http://127.0.0.1:8080/v1
   ```
3. 「家长角落 → 设置」里勾选启用，填电脑的局域网地址（如 `http://192.168.1.10:8765`，电脑和手机同一个 Wi-Fi），点「测试连接」。
4. 聊天时阿宝会先试本机服务（4.5 秒超时），失败就用话题树里的预设回复，不会卡住；出门在外就是纯离线。

> 说明：`/chat` → 大模型 → 本机 VITS → `audio` 的整条链路已用一个假的 OpenAI 兼容服务（stub）跑通并接进 App 验证过（动态回复会替换气泡文字并播放）；真实 llama.cpp / Ollama 模型没有在本机实测。

## 四、部署到 GitHub Pages（手机用）

和 OKR PWA 一样的做法：

1. 新建 GitHub 仓库（如 `shanghainese-pwa`），把本目录推到仓库根目录（`models/`、`.venv-*` 已在 `.gitignore`，不会被推上去）。
2. 仓库 **Settings → Pages → Deploy from a branch → main / (root) → Save**。
3. 等 1–2 分钟，得到 `https://<用户名>.github.io/shanghainese-pwa/`。
4. iPhone Safari 打开 → 分享 → **添加到主屏幕**；Android Chrome 打开 → 菜单 → **安装应用**。以后从图标进入就是全屏 App。
5. 手机麦克风跟读需要 HTTPS，GitHub Pages 已满足；用电脑 IP 在局域网里打开时跟读按钮会自动隐藏。

## 五、怎么玩（给孩子）

- 首页点「阿宝」：阿宝用上海话问好（同时解锁浏览器的自动播放）。
- 🎭 **白相去**：6 关，每关 4 轮、约 1 分钟；过关得 ⭐。
- 💬 **搭阿宝讲闲话**：5 个话题树，点图卡和和阿宝你来我往。
- 对话页：🔊 再听一遍；🎤 跟阿宝念（录 5 秒回放）。
- 🏠 回首页；首页右上角 ⚙️ **长按 3 秒** 进「家长角落」。

「家长角落」里有：全部台词对照表（逐句 🔊 试听）、语音 A/B 切换、普通话小字开关、本机服务地址、重置星星、清空离线缓存、来源与许可。

## 六、台词与写法

- 写法遵循钱乃荣《上海话大词典》约定（见 `data/ref/wu_canonical.toml`）：勿（不）、伐（只作句末疑问助词）、搿（这）、个（的）、辣海（在）、葛末（那么）；词典词表里写作「困觉」「唻」「几钿」，台词沿用。
- 全部台词 + 普通话对照 + **请长辈核对的疑点清单** 在 [`docs/台词对照.md`](docs/台词对照.md)。改台词请改 `data/*.js`，再跑 `node scripts\check_content.mjs`。
- `data/ref/` 里是编写时参考的词表（来自 WuTalk 等），App 不加载。

## 七、目录结构

```
index.html  styles.css  app.js          入口与主流程（原生 JS，无构建）
js/keys.js      台词 → 音频文件名哈希（与生成脚本一致）
js/store.js     进度⭐ / 设置（仅本机 localStorage）
js/player.js    播放：manifest 本地音频 → 浏览器普通话兜底
js/recorder.js  跟读录音（MediaRecorder）
js/chat.js      可选本机服务调用
js/lines.js     收集台词（覆盖率 / 预取）
js/parent.js    家长角落
data/*.js       台词（scenes / chat / ui）
data/ref/       参考词表与 NOTICE（不参与运行）
audio/          lines.json、manifest.json、mp3/*.mp3（提交）、vits/*.wav（不提交）
scripts/check_content.mjs   校验 + 生成清单与对照表
scripts/encode_mp3.mjs      把 audio/vits 的 wav 压成 audio/mp3（64kbps）
scripts/build_single.mjs    打包单文件版 阿宝讲上海话.html（内嵌全部 mp3 音频）
scripts/tts_vits/           主力语音生成（VITS，免费）
scripts/tts_cosy/           可选高保真（CosyVoice2-Wu，免费但慢）
scripts/gen_icons.py        生成 PWA 图标（Pillow）
scripts/verify_audio_asr.py 可选：用免费吴语 ASR 回听生成的音频，检查发音是否对得上台词
local_server/               可选「随便聊」本机服务（标准库）
docs/台词对照.md            给长辈的核对表
sw.js  manifest.webmanifest  icons/       PWA
models/  .venv-tts/  .venv-cosy/          模型与虚拟环境（gitignore）
```

## 八、开发 / 验证

```powershell
node scripts\check_content.mjs      # 结构 + 写法 + 音频覆盖率；失败会退出码 1
python -m http.server 8000          # 或无音频时也可先用浏览器语音走通关卡
```

已做的验证（headless Chrome 430×880 手机视口 + 本机）：
- 无音频时浏览器普通话兜底、有音频时本地音频（mp3 / 单文件内嵌）播放，都能完整走完第 1 关并写入 ⭐；聊天话题「小动物」完整走通（聊天不加星）。
- 家长入口长按 3 秒进入，台词对照 214 行、语音 Tab、设置 Tab 正常。
- 跟读：用 Chrome 假麦克风录 5 秒自动停 → 自动回放 → 按钮恢复 → 继续点选项正常。
- 语音：VITS 生成 211 句 wav（约 16MB，平均 1–2 秒/句），压 mp3 后约 3.1MB；发现模型第 2 个说话人听不清，已全部改用第 1 个说话人并用语速/音调区分角色。
- 发音自检：`.venv-tts\Scripts\python.exe scripts\verify_audio_asr.py`（需 `sherpa-onnx` + `models/asr-wu/` 的 133MB 模型）把 211 句音频用吴语 ASR 听写回来，归一化字符错误率 **17.8%**（ASR 在真实长语音上的基线约 14%，短句语气词更容易听错）。据此改掉了「晚安 / 好梦」等模型读不准的说法，并替换了几句听不清的台词。
- 可选「随便聊」：stub 大模型下动态回复、音频播放、下一轮推进正常；没有大模型时 502，App 落回预设回复。
- **还没做的**：真机（iPhone/Android 加到主屏幕）、真实 llama.cpp/Ollama 模型、可选 CosyVoice2-Wu 高保真语音。

## 九、隐私与许可

- 无账号、无网络请求（除可选的局域网「随便聊」）；进度与设置只存本机 `localStorage`。
- **VITS 上海话模型**（CjangCjengh/Shanghainese-TTS）：模型页声明禁止商用，个人非商用使用；模型文件不入库，只有合成出的音频随项目发布。
- **CosyVoice2-Wu**（ASLP-lab/WenetSpeech-Wu-Speech-Generation）：Apache-2.0。
- **用词/正字参考**：x-yy-x/WuTalk 沪语词表与句对、jdhe1120/shanghainese-asr-evals 的正字约定（钱乃荣《上海话大词典》）。
- 台词自写，仅作家庭学习之用；若要公开发布或商用，请先核对各模型/数据许可。

## 十、以后可以加

- 吴语 ASR：[sherpa-onnx Conformer-U2pp-Wu int8](https://huggingface.co/csukuangfj2/sherpa-onnx-wenetspeech-wu-u2pp-conformer-ctc-zh-int8-2026-02-03)（133MB，CPU 约 110ms/句）做「听懂小囡讲啥」；
- [ZaonheIn](https://github.com/yuanhao-chen-nyoeghau/ZaonheIn)（MIT）的音节音频做拼读卡片；
- AI 生成角色插画替换 emoji。
