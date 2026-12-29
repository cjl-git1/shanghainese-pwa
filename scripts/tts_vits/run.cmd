@echo off
rem 批量生成上海话 VITS 音频（先跑 node scripts\check_content.mjs 更新台词清单）
cd /d "%~dp0..\.."
if not exist ".venv-tts\Scripts\python.exe" (
  echo [1/3] 创建 Python 3.12 虚拟环境...
  py -3.12 -m venv .venv-tts
  echo [2/3] 安装 torch CPU + 文本依赖（国内镜像）...
  ".venv-tts\Scripts\python.exe" -m pip install --disable-pip-version-check -q -i https://pypi.tuna.tsinghua.edu.cn/simple numpy cn2an opencc-python-reimplemented torch
)
echo [3/3] 生成音频...
".venv-tts\Scripts\python.exe" "scripts\tts_vits\gen_vits.py" %*
if exist "scripts\build_single.mjs" (
  echo [4/4] 更新单文件版 阿宝讲上海话.html ...
  node "scripts\build_single.mjs"
)
