@echo off
rem 可选高保真语音：CosyVoice2-Wu（约 3.8GB，CPU 很慢，建议过夜跑）
cd /d "%~dp0..\.."
if not exist ".venv-cosy\Scripts\python.exe" (
  echo 请先创建 .venv-cosy 并安装 CosyVoice 依赖，见 scripts\tts_cosy\gen_cosy.py 文件头。
  exit /b 1
)
".venv-cosy\Scripts\python.exe" "scripts\tts_cosy\gen_cosy.py" %*
