@echo off
rem 可选「阿宝随便聊」本机服务：需要本机 llama.cpp / Ollama 等 OpenAI 兼容大模型（免费）
cd /d "%~dp0.."
".venv-tts\Scripts\python.exe" "local_server\server.py" %*
