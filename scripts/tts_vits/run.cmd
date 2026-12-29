@echo off
rem 批量生成上海话 VITS 音频 -> 压 mp3 -> 更新单文件版 阿宝讲上海话.html
cd /d "%~dp0..\.."
if not exist ".venv-tts\Scripts\python.exe" (
  echo [1/5] 创建 Python 3.12 虚拟环境...
  py -3.12 -m venv .venv-tts
  echo [2/5] 安装 torch CPU + 文本依赖（国内镜像）...
  ".venv-tts\Scripts\python.exe" -m pip install --disable-pip-version-check -q -i https://pypi.tuna.tsinghua.edu.cn/simple numpy cn2an opencc torch
)
echo [3/5] 生成 wav 音频...
".venv-tts\Scripts\python.exe" "scripts\tts_vits\gen_vits.py" %*
if exist "node_modules\@breezystack\lamejs" (
  echo [4/5] 压成 mp3 ...
  node "scripts\encode_mp3.mjs"
) else (
  echo [4/5] 跳过 mp3 压缩（先在项目根目录运行 npm install 即可启用）
)
if exist "scripts\build_single.mjs" (
  echo [5/5] 更新单文件版 阿宝讲上海话.html ...
  node "scripts\build_single.mjs"
)
