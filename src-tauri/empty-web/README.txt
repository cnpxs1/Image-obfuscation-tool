此目录刻意不包含网页资源。

发布版不会把前端嵌入 EXE，而是在启动时动态读取 EXE 同级的 web/ 目录；
开发模式由 Tauri 的 devUrl 加载 Vite 开发服务器。便携包的 web/ 内容由
scripts/package-desktop.mjs 从 dist/static/ 组装。
