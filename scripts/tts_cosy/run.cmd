@echo off
rem CosyVoice2-Wu 批量生成（默认音色）：下载模型 -> 合成 wav -> 压 mp3 -> 重新打包网页与单文件版
cd /d "%~dp0..\.."
if not exist ".venv-cosy\Scripts\python.exe" (
  echo 还没有 .venv-cosy，请按 README 第七节「CosyVoice2-Wu」一次性准备环境（pip install 那几行）。
  exit /b 1
)
if not exist "models\CosyVoice2-Wu-SFT\llm.pt" (
  echo [1/4] 并发下载 CosyVoice2-Wu-SFT 模型（约 3.8GB）...
  python "scripts\tts_cosy\download_models_fast.py"
)
echo [2/4] 合成 wav（无独显较慢，可开两个窗口分别加 --shard 0/2 与 --shard 1/2）...
".venv-cosy\Scripts\python.exe" "scripts\tts_cosy\gen_cosy.py" --threads 10 %*
echo [3/4] 压成 mp3（48kbps）...
if not exist "node_modules\@breezystack\lamejs" call npm install --no-audit --no-fund
node "scripts\encode_mp3.mjs" --provider cosy
echo [4/4] 重新打包 app.bundle.js 与单文件版...
node "scripts\build_web.mjs"
node "scripts\build_single.mjs"
