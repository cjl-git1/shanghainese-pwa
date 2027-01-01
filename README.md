# 阿宝讲上海话

给 3 岁多小朋友的上海话对话软件：**情景对话闯关** + **搭阿宝讲闲话**，手机和电脑都能用。

> 在线版（手机 / 电脑浏览器直接打开）：<https://cjl-git1.github.io/shanghainese-pwa/> ｜ 代码仓库：<https://github.com/cjl-git1/shanghainese-pwa>

- **不花钱**：语音用免费开源的 **CosyVoice2-Wu-SFT**（ASLP-lab，Apache-2.0）在本机提前合成成 mp3，跟着网页一起发布。App 运行时**不调用任何付费接口、不需要 key**。
- **离线可用**：PWA，装到手机主屏幕后断网也能玩（听过的音频会缓存）。
- **为不识字的孩子设计**：全靠大图和声音；每轮 2 个图卡选项，点图卡就算回答；文字只给家长看。
- **不打击发音**：不做语音识别打分。角色每说一句都有「🎤 跟阿宝念」——录 5 秒自己的声音再回放，孩子自己听、自己比。
- **只用上海话回**：阿宝和所有角色只说上海话；孩子用普通话、上海话或者混着讲都没关系。可选的「随便聊」提示词里也写死：不管小朋友讲普通话还是沪普混说，听懂了也只回上海话。
- **可控**：6 个生活场景闯关 + 5 个聊天话题，台词固定、长辈可过目；「随便聊」是可选加装项，连不上自动落回离线话题树。
- 无账号、无统计、无广告、无外链。

---

## 一点五、最简单：双击打开（单文件版）

直接双击项目根目录的 **`阿宝讲上海话.html`** 就能用——样式、代码、台词、211 句上海话音频（CosyVoice，mp3）全部内嵌在这一个文件里（约 4.2MB），不需要启动服务器、不需要联网。

- 改完台词或重新生成语音后，运行 `npm run build` 重新打包（会同时更新 `app.bundle.js` 和单文件版）。
- 单文件版里跟读录音在部分浏览器（file:// 下）可能不可用，按钮会自动隐藏；麦克风跟读和 PWA 离线安装请用服务器版 / GitHub Pages 版。
- 如果双击后打开的是记事本/编辑器而不是浏览器：右键 → 打开方式 → 选 Edge/Chrome。

## 一、服务器版：电脑本地跑（完整功能，含跟读与 PWA）

```powershell
cd C:\Users\78779\Desktop\ccc\shanghainese
python -m http.server 8000
```

浏览器打开 <http://127.0.0.1:8000>。此时如果还没生成语音，会自动退回浏览器普通话语音顶着。

## 二、手机侧加载提速（已做）

弱网（尤其国内访问 github.io）下容易卡，做了这些：

| 之前 | 现在 |
|---|---|
| 首屏要加载 11 个 JS 模块 + CSS，任何一个慢/失败页面就白屏 | 打包成 1 个 `app.bundle.js`（约 74KB，gzip 后约 22KB），首屏只剩 页面 + 1 个 CSS + 1 个 JS + 音频清单 |
| 进入一关就并发预取整关约 20 个音频，跟正在播的这句抢带宽 | 当前这一轮的 5 句最优先，其余各轮在后台逐句顺序预热；同一时间最多 1 个下载，预取和播放共用同一次下载，绝不重复请求 |
| mp3 64kbps，平均 15KB/句，全部 3.1MB | **mp3 48kbps，CosyVoice 平均 14.8KB/句（3.04MB）**，VITS 备用 11.4KB/句（2.35MB） |
| 音频加载卡住时一直等；等待超时后这句直接没声音 | 每句先把整段 mp3 取成 Blob 再交给 `<audio>` 播（播到一半不会卡）；超过 10 秒还没取到，这句立刻改用浏览器普通话语音顶上——有声音、流程不卡；所选音色缺句时先用另一套本地音频顶 |
| 弱网下脚本没加载出来 = 一直白屏 | 首屏看门狗：9 秒没启动就弹「网络有点慢，点我重试」按钮；网络恢复（online）自动刷新 |
| Service Worker 预缓存 20 个文件 | 只预缓存 页面 + CSS + 1 个 JS + 清单 + 图标（v5），逐个安装、个别失败不拖垮整个离线外壳 |

首次打开需要联网把外壳（约 100KB）拉下来；之后再打开 Service Worker 直接走本机缓存，基本秒开。

## 三、生成上海话语音（免费，本机离线跑）

台词都在 `data/scenes.js`、`data/chat.js`、`data/ui.js`。改完台词先：

```powershell
node scripts\check_content.mjs          # 校验台词 + 写 audio/lines.json + docs/台词对照.md
```

### 3.1 默认音色：CosyVoice2-Wu（推荐）

模型 [ASLP-lab/WenetSpeech-Wu-Speech-Generation](https://huggingface.co/ASLP-lab/WenetSpeech-Wu-Speech-Generation) 的 `CosyVoice2-Wu-SFT`（Apache-2.0，约 3.8GB，零样本），推理代码是 [FunAudioLLM/CosyVoice](https://github.com/FunAudioLLM/CosyVoice) + [shivammehta25/Matcha-TTS](https://github.com/shivammehta25/Matcha-TTS)。

一次性准备（本机已配好，换电脑时照做）：

```powershell
# 1) 模型（8 路并发走 ModelScope，约 6 分钟）→ models\CosyVoice2-Wu-SFT\
python scripts\tts_cosy\download_models_fast.py

# 2) 推理代码 → models\CosyVoice\ 与 models\CosyVoice\third_party\Matcha-TTS\
git clone --depth 1 https://github.com/FunAudioLLM/CosyVoice.git models\CosyVoice
git clone --depth 1 https://github.com/shivammehta25/Matcha-TTS.git models\CosyVoice\third_party\Matcha-TTS

# 3) 环境（Python 3.12）
py -3.12 -m venv .venv-cosy
.venv-cosy\Scripts\python.exe -m pip install -i https://pypi.tuna.tsinghua.edu.cn/simple numpy==1.26.4 torch==2.9.1 torchaudio==2.9.1
.venv-cosy\Scripts\python.exe -m pip install -i https://pypi.tuna.tsinghua.edu.cn/simple onnxruntime openai-whisper transformers==4.51.3 diffusers==0.29.0 conformer==0.3.2 einops hyperpyyaml omegaconf inflect modelscope librosa==0.10.2 soundfile hydra-core lightning x-transformers tiktoken pyarrow rich scipy regex matplotlib rootutils pyworld
```

生成：

```powershell
# 单进程（约 24–40 秒/句；211 句约 1.5 小时）
scripts\tts_cosy\run.cmd
# 推荐：两个窗口并行（各 10 线程，本机 i9-13900H 实测两进程同时跑约 75 分钟跑完 211 句）
.venv-cosy\Scripts\python.exe scripts\tts_cosy\gen_cosy.py --shard 0/2 --threads 10
.venv-cosy\Scripts\python.exe scripts\tts_cosy\gen_cosy.py --shard 1/2 --threads 10
```

- 输出 `audio/cosy/<key>.wav`（24kHz），已存在自动跳过，`--force` 重生成，`--only <key,key>` 只跑某几句。
- 提示音是 WuTalk 仓库的 `data/tts_prompt/prompt.wav`（脚本首次运行自动下载到 `models/prompts/`）；同一提示音，靠语速区分角色：囡囡 1.12、阿宝 1.05、大人 0.95。
- 跑完再执行 `node scripts\encode_mp3.mjs --provider cosy`（`run.cmd` 会自动做）压成 `audio/mp3-cosy/<key>.mp3`（48kbps，共 3.04MB）并写入 manifest。

### 3.2 备用音色：VITS（几分钟跑完）

[CjangCjengh/Shanghainese-TTS](https://huggingface.co/spaces/CjangCjengh/Shanghainese-TTS)（VITS，模型页声明**禁止商用**，家庭自用；模型 159MB 首次自动下载到 `models/vits-wu/`）：

```powershell
scripts\tts_vits\run.cmd
```

- 输出 `audio/vits/<key>.wav` → 压成 `audio/mp3/<key>.mp3`。
- 注意：该模型配置里第 2 个说话人实测听不清（ASR 回听错误率 75%），全部角色改用第 1 个说话人 + 语速/变调区分。
- 用途：CosyVoice 某句没生成成功时的兜底（前端会自动顶上），或家长在「家长角落 → 语音」手动切过去。

### 3.3 压 mp3 与打包

```powershell
npm install                    # 只需一次：装 @breezystack/lamejs（纯 JS 编码器，不用 ffmpeg）
node scripts\encode_mp3.mjs    # 两套都压：audio/vits + audio/cosy → audio/mp3 + audio/mp3-cosy，48kbps
npm run build                  # 打包 app.bundle.js + 单文件版 阿宝讲上海话.html
```

- 仓库只提交 `audio/mp3*/*.mp3`、`audio/manifest.json`、`app.bundle.js`；单文件版不提交（gitignore，可重建）；wav 源文件和 `models/` 不入库。
- 管线：`check_content.mjs` →（CosyVoice / VITS 生成 wav）→ `encode_mp3.mjs` → `build_web.mjs` + `build_single.mjs`。

## 四、可选：「阿宝随便聊」（本机大模型，免费）

默认聊天是 5 个离线话题树，已经够 3 岁孩子玩。想的话可以加一个「阿宝现编一句上海话」：

1. 本机跑一个 OpenAI 兼容的大模型服务，例如 [llama.cpp](https://github.com/ggml-org/llama.cpp) 的 `llama-server -m qwen2.5-3b-instruct-q4_k_m.gguf --port 8080 --host 127.0.0.1`（或 Ollama：`ollama serve`，`--llm http://127.0.0.1:11434/v1 --model qwen2.5:3b`）。
2. 启动本机服务（用 VITS 的 `.venv-tts` 环境，顺便带上本机 VITS 语音合成）：
   ```powershell
   local_server\start.cmd --llm http://127.0.0.1:8080/v1
   ```
3. 「家长角落 → 设置」里勾选启用，填电脑的局域网地址（如 `http://192.168.1.10:8765`，电脑和手机同一个 Wi-Fi），点「测试连接」。
4. 聊天时阿宝会先试本机服务（4.5 秒超时），失败就用话题树里的预设回复，不会卡住；出门在外就是纯离线。

> 说明：`/chat` → 大模型 → 本机 VITS → `audio` 的整条链路已用一个假的 OpenAI 兼容服务（stub）跑通并接进 App 验证过；真实 llama.cpp / Ollama 模型没有在本机实测。本机服务里的语音仍用 VITS（没有接 CosyVoice 以省内存）。

## 五、部署到 GitHub Pages（手机用）

1. 仓库 <https://github.com/cjl-git1/shanghainese-pwa> 已开 Pages（main 分支根目录），推送后 1–2 分钟自动更新。
2. 平时更新：`git add -A && git commit -m "…" && git push`（推之前记得先 `node scripts\encode_mp3.mjs` + `npm run build`，让 `app.bundle.js` 和 mp3 是最新的）。
3. iPhone Safari 打开 → 分享 → **添加到主屏幕**；Android Chrome → 菜单 → **安装应用**。从图标进入就是全屏 App。
4. 手机麦克风跟读需要 HTTPS，GitHub Pages 已满足。

## 六、怎么玩（给孩子）

- 首页点「阿宝」：阿宝用上海话问好（同时解锁自动播放）。
- 🎭 **白相去**：6 关，每关 4 轮；过关得 ⭐。
- 💬 **搭阿宝讲闲话**：5 个话题树，点图卡和和阿宝你来我往。
- 对话页：🔊 再听一遍；🎤 跟阿宝念（录 5 秒回放）；🏠 回首页。
- 首页右上角 ⚙️ **长按 3 秒** 进「家长角落」：全部台词逐句试听、音色切换（CosyVoice2-Wu 默认 / VITS 备用）、普通话小字开关、本机服务地址、重置星星、清空离线缓存、来源与许可。

## 七、台词与写法

- 写法遵循钱乃荣《上海话大词典》约定（见 `data/ref/wu_canonical.toml`）：勿（不）、伐（只作句末疑问助词）、搿（这）、个（的）、辣海（在）、葛末（那么）；词典词表里写作「困觉」「唻」「几钿」，台词沿用。
- 全部台词 + 普通话对照 + **请长辈核对的疑点清单** 在 [`docs/台词对照.md`](docs/台词对照.md)。改台词请改 `data/*.js`，再跑 `node scripts\check_content.mjs`。
- `data/ref/` 里是编写时参考的词表（来自 WuTalk 等），App 不加载。

## 八、目录结构

```
index.html  styles.css  app.bundle.js（npm run build 生成，提交）  入口与打包后的脚本
app.js  js/*.js  data/*.js          源码模块（index.html 不直接加载，打包进 app.bundle.js）
js/keys.js      台词 → 音频文件名哈希（与生成脚本一致）
js/store.js     进度⭐ / 设置（仅本机 localStorage；默认 cosy，家长手动切过就记住）
js/player.js    播放：manifest 本地音频（cosy→vits→浏览器普通话回退），8 秒卡顿兜底
js/recorder.js  跟读录音（MediaRecorder）
js/chat.js      可选本机服务调用
js/lines.js     收集台词（覆盖率 / 每轮预取）
js/parent.js    家长角落
data/ref/       参考词表与 NOTICE（不参与运行）
audio/          lines.json、manifest.json、mp3/*.mp3（VITS 备用）、mp3-cosy/*.mp3（CosyVoice 默认）、vits/*.wav 与 cosy/*.wav（wav 不提交）
scripts/check_content.mjs    校验 + 生成清单与对照表
scripts/encode_mp3.mjs       wav → mp3（48kbps），更新 manifest（vits / cosy 两套）
scripts/build_web.mjs        打包 app.bundle.js
scripts/build_single.mjs     打包单文件版 阿宝讲上海话.html（内嵌 mp3）
scripts/lib/bundle.mjs       极简打包器（上面两个共用）
scripts/lib/cdp.mjs          零依赖 headless Chrome 驱动（下面两个测试脚本共用）
scripts/e2e_full.mjs         全量点按测试：6 关 + 5 话题 + 家长角落 + 网络失败统计
scripts/verify_audio.mjs     全量音频体检：每句 mp3 在浏览器里真解码，查静音/过短/缺句/孤儿
scripts/verify_audio_asr.py  可选：用免费吴语 ASR 回听 wav，检查发音对不对得上台词
scripts/tts_cosy/            CosyVoice2-Wu 下载（并发版）与批量生成
scripts/tts_vits/            VITS 备用音色批量生成
scripts/gen_icons.py         生成 PWA 图标（Pillow）
local_server/                可选「随便聊」本机服务（标准库）
docs/台词对照.md             给长辈的核对表
sw.js  manifest.webmanifest  icons/       PWA（缓存版本 shx-v5）
models/  .venv-tts/  .venv-cosy/  node_modules/   模型、环境与依赖（gitignore）
```

## 九、开发 / 验证

```powershell
node scripts\check_content.mjs                                     # 台词校验 + 生成 lines.json / 对照表
python -m http.server 8000                                         # 本地起服务（新开一个窗口）
node scripts\verify_audio.mjs --base http://127.0.0.1:8000/        # 全部音频浏览器解码体检（两套都查）
node scripts\e2e_full.mjs   --base http://127.0.0.1:8000/          # 6 关 + 5 话题全量点按
node scripts\e2e_full.mjs   --base https://cjl-git1.github.io/shanghainese-pwa/ --only greet   # 线上抽测
```

本机实测结果（2026-12-30，CosyVoice 默认 + VITS 备用）：

- **台词**：211 句（adult 58 / abao 76 / child 77），全部有 CosyVoice 和 VITS 两套 mp3。
- **音频体检** `verify_audio.mjs`：422 个 mp3 全部在 headless Chrome 里 `decodeAudioData` 成功；CosyVoice 211 句共 3.04MB、平均 14.8KB/句、时长 0.98–5.26s（平均 2.52s），无静音、无过短/过长、无削波；VITS 211 句共 2.35MB、平均 11.4KB/句。
- **发音自检** `verify_audio_asr.py`（吴语 ASR 回听，归一化字符错误率）：CosyVoice **12.1%**（逐字一致 104/211 句），VITS 17.8%（60/211）——ASR 在真实长语音上的基线约 14%，短句语气词更容易听错。据此在 CosyVoice 之前已把 VITS 读不准的「晚安 / 好梦」改成了「明朝会 / 困得香香个」。
- **全量点按** `e2e_full.mjs`：6 关 + 5 个话题从头玩到过关（78 次点选）全部通过，得 6 颗星，家长角落台词表 214 行、语音覆盖 CosyVoice 211/211、VITS 211/211。
  - 本机：357 秒，339 个请求 0 失败、0 控制台/页面异常；音频请求 203 个（重复台词走内存缓存不重复下载）。
  - 线上 GitHub Pages（同一套脚本指向线上地址）：369 秒全部通过，6/6 + 5/5，0 失败、0 异常。首屏/外壳请求 8 个（页面、styles.css、app.bundle.js、manifest、图标 ×3、manifest.json；日志里那些 `<uuid>:206` 是浏览器对已在内存里的音频做分段读取，不是额外的网络文件）。
- **弱网模拟**（`e2e_full.mjs --only greet --kbps 80` / `--kbps 40`，用 CDP 限速到 80 / 40 KB/s）：两种限速下第 1 关都完整通过（约 32 秒），21 个音频各下载一次、0 请求失败、0 页面异常——没有出现卡住或静音跳句。20 KB/s 时首屏 9 秒看门狗会按预期弹出「点我重试」（外壳约 110KB，弱网首次加载需要更久，可点重试或等网络恢复自动刷新）。
- **可选「随便聊」**：stub 大模型下动态回复、音频播放、下一轮推进正常；没有大模型时 502，App 落回预设回复。
- **还没做的**：真机（iPhone/Android 加到主屏幕）实测、真实 llama.cpp/Ollama 模型。

## 十、隐私与许可

- 无账号、无网络请求（除可选的局域网「随便聊」）；进度与设置只存本机 `localStorage`。
- **CosyVoice2-Wu**（ASLP-lab/WenetSpeech-Wu-Speech-Generation）：Apache-2.0；推理代码 FunAudioLLM/CosyVoice、shivammehta25/Matcha-TTS；提示音来自 x-yy-x/WuTalk 的 `data/tts_prompt/prompt.wav`。生成出的 mp3 随项目发布。
- **VITS 上海话模型**（CjangCjengh/Shanghainese-TTS，备用音色）：模型页声明禁止商用，个人非商用使用；模型文件不入库。
- **用词/正字参考**：x-yy-x/WuTalk 沪语词表与句对、jdhe1120/shanghainese-asr-evals 的正字约定（钱乃荣《上海话大词典》）。
- 台词自写，仅作家庭学习之用；若要公开发布或商用，请先核对各模型/数据许可。

## 十一、以后可以加

- 吴语 ASR：[sherpa-onnx Conformer-U2pp-Wu int8](https://huggingface.co/csukuangfj2/sherpa-onnx-wenetspeech-wu-u2pp-conformer-ctc-zh-int8-2026-02-03)（133MB，CPU 约 110ms/句）做「听懂小囡讲啥」；
- [ZaonheIn](https://github.com/yuanhao-chen-nyoeghau/ZaonheIn)（MIT）的音节音频做拼读卡片；
- AI 生成角色插画替换 emoji；
- 给 CosyVoice 找第二个提示音（女童声）给囡囡，进一步拉开角色音色。
