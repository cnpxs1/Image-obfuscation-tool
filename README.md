# Image-obfuscation-tool

**基于希尔伯特空间填充曲线的纯前端图像混淆 / 解混淆工具**

![GitHub Stars](https://img.shields.io/github/stars/cnpxs1/Image-obfuscation-tool?style=flat-square) ![GitHub Forks](https://img.shields.io/github/forks/cnpxs1/Image-obfuscation-tool?style=flat-square) ![License: MIT + CC BY-NC-SA 4.0](https://img.shields.io/badge/license-MIT%20%2B%20CC%20BY--NC--SA%204.0-blue?style=flat-square) ![Commits](https://img.shields.io/github/commit-activity/y/cnpxs1/Image-obfuscation-tool?style=flat-square&label=Total%20Commits) ![HTML](https://img.shields.io/badge/language-HTML%20%2B%20Native%20JS-orange?style=flat-square)

---

## 项目简介

Image-obfuscation-tool 是一个完全在浏览器本地运行的图像工具。它使用希尔伯特空间填充曲线重排像素，实现可逆的图像混淆与解混淆，并提供批量处理、实时预览、筛选整理和多格式导出功能。

所有图片数据与像素运算都留在当前浏览器中，不需要后端服务，也不会上传图片。项目采用原生 HTML、CSS 和 JavaScript 编写，支持多文件静态站点、单文件 HTML、ZIP / 7z 分发以及 PWA 离线访问。

当前界面已完成桌面端与移动端的响应式整合，支持浅色 / 深色主题、中英文界面、自定义语言文件、Viewer.js 图片预览和会话级本地缓存。

## 核心特性

- **纯前端、本地处理**：图片读取、像素重排、缩略图生成与格式转换均在浏览器内完成，运行时没有后端依赖。
- **希尔伯特曲线混淆**：使用希尔伯特曲线遍历顺序和黄金分割偏移重排像素；混淆与解混淆互为逆过程，不是随机打乱像素。
- **批量工作流**：支持拖拽或多选导入图片、导入 ZIP、批量混淆、解混淆、还原、保存和删除。
- **筛选与选择**：左侧栏可按全部、原始、已混淆、已解混淆筛选；支持网格 / 列表视图和已选图片批量操作。
- **多格式输出**：支持保存为 PNG、JPG、BMP 或 WebP，可设置 JPG / WebP 质量、无损 WebP 以及无透明格式的背景色；支持逐个下载和 ZIP 打包下载。
- **图片预览**：集成 Viewer.js，支持缩放、旋转、翻转、切换和播放；加载失败时自动降级到内置基础查看器。
- **响应式与主题**：桌面端使用侧栏工作区，平板使用抽屉与悬浮操作岛，移动端使用抽屉、底部操作栏与内容区预览；支持浅色和深色主题。
- **高效计算与存储**：使用 Web Worker 池处理像素任务，图片临时存放在 Cache API 或 IndexedDB 中。
- **国际化与离线**：内置简体中文和英文界面，支持导入自定义语言文件；多文件静态站点支持 PWA。

## 快速开始

### 在线访问

直接打开 GitHub Pages：

<https://cnpxs1.github.io/Image-obfuscation-tool/>

该站点由 GitHub Actions 构建 `dist/static`，再通过 GitHub Pages 官方 Actions 直接发布。仓库需要在 GitHub 的 `Settings → Pages → Build and deployment → Source` 中选择 **GitHub Actions**。

### 本地运行

需要 Node.js（`>= 22.12.0`）和 pnpm。项目在 `package.json` 中声明的 pnpm 版本为 `pnpm@12.31.0`。

```bash
git clone https://github.com/cnpxs1/Image-obfuscation-tool.git
cd Image-obfuscation-tool
pnpm install
pnpm dev
```

开发服务器默认监听 `http://localhost:5173`。修改源码后如需验证完整产物：

```bash
pnpm build
pnpm preview
```

`pnpm preview` 预览 `dist/static`，默认地址为 `http://localhost:4173`。

### 构建产物

| 路径 | 说明 |
| --- | --- |
| `dist/static/` | 多文件静态站点，可直接部署到任意静态服务器 |
| `dist/single/index.html` | 完全自包含的单文件 HTML，第三方库、样式与图标均已内联（项目图标为内联 SVG） |
| `dist/image-obfuscation-tool-static.zip` | `dist/static` 的 ZIP 压缩包（包根目录附带 `server.py`，兼容性优先） |
| `dist/image-obfuscation-tool-static.7z` | `dist/static` 的 7z 压缩包（包根目录附带 `server.py`，体积更小） |

压缩包根目录包含站点文件和 `server.py`，但 `server.py` 不会复制到 `dist/static/`。多文件站点建议通过 HTTP 服务访问；单文件产物可直接在浏览器中打开。GitHub Pages 由 Actions 直接发布 `dist/static`，本地构建的 `dist/` 不入库。

### Windows 桌面端（Tauri 2）

Windows 桌面端使用 Tauri 2 动态加载外置网页资源，像素处理和预览逻辑仍由同一份 `dist/static` 提供；桌面端归档解压与“打包下载”由同目录的完整 `7z.dll` 完成。需要 Windows 10/11 x64、WebView2 Runtime、Node.js、pnpm、Rust 1.94+、Visual Studio C++ 桌面生成工具和 Windows SDK。

```bash
pnpm install
pnpm windows:dev      # 启动 Vite + Tauri 开发窗口
pnpm windows:test     # 运行 Rust 会话存储、归档解压与 7z.dll 导出的单元测试
pnpm windows:build    # 生成 Windows 前端并打包便携式 ZIP 与同名解压目录
```

便携式压缩包输出到 `dist/windows/image-obfuscation-tool_<版本>_x64-portable.zip`；同时在同目录生成同名解压目录 `dist/windows/image-obfuscation-tool_<版本>_x64-portable/`，内容与 ZIP 一致，可直接运行其中的 EXE。压缩包根目录包含 `Image Obfuscation Tool.exe`、完整的 `7z.dll`、`7-Zip-LICENSE.txt`、可见的 `web/` 网页目录、原样包含的 `README.md` 和项目许可证文件，完整解压后直接运行 EXE 即可，无需安装，也不会生成独立安装程序。EXE 不内嵌网页；启动时动态读取同目录的 `web/`，通过本地 `iotweb` 协议加载。`web/` 缺失或缺少必要入口文件（`index.html`、`js/app.js`、`js/platform/windows/bridge.js`）时会直接弹出错误并退出，不使用内嵌回退。更新 Web 时用 `pnpm build:static` 的 `dist/static` 内容替换整个 `web/` 后重启程序即可。`7z.dll` 必须与 EXE 保持同级，缺失时导入压缩包会显示 `7z.dll 不可用` 的错误。`pnpm windows:dev` 开发模式仍由 Vite 提供页面。运行需要 Windows 10/11 x64 与 WebView2 Runtime（Windows 通常已预装，便携包不内置运行时）。应用图标直接复用 `img/icons/favicon/RGBA/Image_obfuscation_tool_alpha.ico`，并复制到 `src-tauri/icons/icon.ico` 供 Tauri 使用。

桌面端与网页端的文件行为不同：

- 普通图片导入后只记录原文件路径，不把原图复制到 Cache API、IndexedDB 或应用临时目录。为加速首次处理，导入后会把原图字节预取到上限 192 MB 的内存；每次批量处理前使用文件大小和修改时间校验，原文件被修改、移动或删除时立即丢弃快照并重新读取或提示不可用。预览和导出仍读取最新原图，应用不会写回原文件。
- 压缩包由完整 `7z.dll` 打开，其中直接包含的受支持图片（PNG、JPEG、GIF、BMP、WebP）会解压到 **EXE 同级的 `.cache`**：`<EXE 目录>\.cache\session-*`。7-Zip 支持 ZIP、7Z、RAR、TAR、CAB、ISO 等常见归档；不递归解压归档内再次打包的归档，暂不支持带密码的归档。删除图片时会删除对应的解压文件；无可用图片时不会保留空的解压目录。
- 桌面端会话图片记录、原图引用、处理结果、缩略图、导出暂存和删除清理由 Rust 后端统一管理。处理结果（`current_`）和缩略图先进入上限 256 MB 的内存 LRU，批处理和导出期间暂停后台写回；结束后按每张图片的最新版本合并写回本次启动的 `<EXE 目录>\.cache\session-<pid>-<毫秒>`，超过内存上限时也会写回并淘汰已落盘条目，未写回的结果不会被淘汰。导出暂存位于同一 `.cache` 会话目录；归档解压图片保存到 `<EXE 目录>\.cache\session-<pid>-<nonce>`。导出完成或取消会清理本次导出暂存。原压缩包不被修改，也不会读入 JS 内存。
- 桌面端开启“打包下载”时，会逐张转码到 Rust 导出暂存目录，再由 `7z.dll` 写出 ZIP 并替换用户确认的目标文件；网页端仍由 fflate 在浏览器内生成 ZIP。当前桌面端导出格式仍为 ZIP。
- 正常退出会删除本次 `.cache` 会话目录并移除空的 `.cache`；异常结束遗留的会话目录会在后续启动时清理超过 24 小时的部分。程序所在目录需要可写。
- 界面设置和自定义语言以格式化 JSON 保存到 `<EXE 目录>\config.json`（键和值均为字符串）；设置变更会立即写入 JSON，“清除配置”会等待写入完成后才刷新。WebView2 的运行数据目录指定为 `<EXE 目录>\.webview2`。应用不再把会话缓存或设置写到 `%LOCALAPPDATA%`；旧版本遗留的 AppData 目录不会被新版本使用。
- 图片和压缩包的导入、拖放以及图片导出使用 Windows 原生选择器。单张图片使用“另存为”；一次保存多张图片时只选择一次目标目录，重名文件自动追加 ` (1)` 等序号，不覆盖已有文件。取消保存不会记为失败。
- 清除配置、删除或替换自定义语言等确认操作在桌面端使用 Windows 原生警告确认框；网页端仍使用浏览器 `confirm()`，网页业务逻辑不变。
- 桌面端窗口隐藏网页顶栏的品牌区域并禁用网页右键菜单；许可证等外部 `http`/`https` 链接使用系统默认浏览器打开。主题切换会同步原生标题栏的亮暗模式与颜色，桌面主界面使用 Windows UI 字体；日志保持网页端的 12px 等宽字体，并显式配置中文字体回退，避免中文落到 `NSimSun`。
- 桌面端不注册 Service Worker，也不使用 Cache API / IndexedDB 保存图片；高级设置中的浏览器“缓存方案”会隐藏，侧栏改为显示会话临时文件占用。
- 桌面端启动一个仅监听 `127.0.0.1` 的只读本机媒体服务，使用每次启动随机生成的令牌，仅按会话图片 ID 提供已导入的原图或派生缓存；不接受文件路径或写操作，也不监听局域网或公网。该服务用于提高 WebView2 读取大图的吞吐量。
- `web/` 中的文件可以直接查看和修改，请只使用可信网页资源：替换网页后，其中的脚本拥有与桌面程序相同的本机文件访问能力。

### 无 Node 环境预览

发布包（ZIP / 7z 解压后的目录）可直接使用：`server.py` 已放在与 `index.html` 同级的包根目录，在该目录执行：

```bash
python server.py
```

或使用任意静态服务器托管站点。`server.py` 默认监听 `8080`，支持 gzip、ETag 与 no-cache。仅使用源码根目录部署时，第三方库的本地降级副本需要先通过 `pnpm sync-assets` 生成，内联语言快照需要先通过 `pnpm gen-langs` 生成。

## 使用方法

### Windows 便携版

1. 下载并完整解压 `image-obfuscation-tool_<版本>_x64-portable.zip` 到任意可写目录，不要直接在压缩包预览窗口中运行。
2. 双击根目录的 `Image Obfuscation Tool.exe` 启动。运行需要 Windows 10/11 x64 与 Microsoft Edge WebView2 Runtime；Windows 通常已预装，缺失时请安装 Microsoft 官方 WebView2 Runtime。
3. 保持 `Image Obfuscation Tool.exe`、`web/`、`7z.dll` 和许可证文件在同一目录，不要单独移动可执行文件或 `7z.dll`。`web/` 缺失、缺少必要入口文件或 `7z.dll` 不可用时，程序会报错退出或无法使用对应功能。
4. 通过「添加图片」选择文件，或将图片 / 压缩包拖入窗口；然后按下方说明进行筛选、处理、预览和保存。
5. 首次运行会在程序目录创建 `.cache`、`.webview2` 与 `config.json`，请确保目录可写。导出完成后会清理本次导出暂存，正常退出会清理本次 `.cache` 会话缓存。

以下操作说明同时适用于网页版和 Windows 桌面端。

### 1. 导入图片

- 通过「添加图片」选择多张图片，或将图片 / ZIP 文件拖入页面。
- 支持 PNG、JPG / JPEG、BMP、WebP 图片，以及包含这些图片的 ZIP 压缩包。
- 导入完成后，图片信息会显示在图片库中；列表视图不生成缩略图，可减少内存占用。

### 2. 筛选、选择与视图

- 左侧「图片」区域提供全部、原始、已混淆、已解混淆四种筛选。
- 可切换网格视图与列表视图；网格视图显示缩略图，列表视图侧重文件信息。
- 通过卡片复选框或「全选」选择图片。执行批量操作时：
  - 已选择图片：仅处理选中的图片；
  - 未选择图片：处理当前筛选结果中的全部图片。
- 移动端通过抽屉访问筛选和批量操作，底部操作栏提供常用入口。

### 3. 处理图片

- **混淆**：按希尔伯特曲线顺序与偏移量重新排列像素。
- **解混淆**：执行逆向像素映射，适用于本工具生成的混淆图片。
- **还原**：直接恢复导入时保存的原始备份，不重新计算像素映射。
- **保存**：按当前选择或全部图片导出。

批量处理期间会显示进度条。进度条滚出主滚动区后，会停靠在内容区头部（`.content-head`）的下边框，滚回后恢复原位。

### 4. 预览图片

- 点击缩略图或列表项打开图片预览。
- Viewer.js 支持缩放、旋转、翻转、前后切换和播放。
- 如果 Viewer.js 无法加载，会自动退回内置基础查看器，仍可查看图片和关闭预览。
- 移动端预览显示在主内容区内，顶部和底部栏仍可使用；底部批量操作只作用于当前预览图片。

### 5. 输出设置

- 保存格式可选 PNG、JPG、BMP、WebP。
- 高级设置中可配置图片质量、无损 WebP 以及无透明通道格式的背景色。
- 可关闭打包下载，逐张保存；开启后会将待保存图片打包为 ZIP。
- 处理结果内部统一以 PNG 保存；保存时会再转换为目标格式。

### 6. 其他界面功能

- 顶栏提供浅色 / 深色主题切换、界面语言菜单和高级设置入口。
- 高级设置中可调整日志级别、处理计时、Viewer.js / Pickr 加载开关、存储后端以及清除本地配置。
- 日志按 `error`（操作失败或核心能力不可用）、`warn`（可恢复降级、部分失败）、`info`（关键状态与批量汇总，含处理计时）、`log`（排障明细）分级。默认级别为 `warn`，调到 `log` 时才记录 `logLog` 排障日志；未捕获异常与未处理的 Promise 拒绝按 `error` 记录。日志数据按帧合并刷新界面，窗口支持搜索、级别过滤、时间戳、自动滚动、复制和停靠到底部；仅有 `log` 级别时不显示悬浮提示按钮。移动端级别筛选位于日志面板底部，搜索框保留在顶部工具栏。

## 技术实现

### 希尔伯特曲线重排

希尔伯特曲线是一种连续空间填充曲线，可以把二维图像坐标映射成一维连续序列。本工具按图像尺寸缓存曲线，并结合黄金分割偏移生成像素置换：

- 混淆时，将源像素按偏移后的曲线顺序写入目标位置；
- 解混淆时，使用相反的偏移方向读取像素，恢复原始排列；
- 「还原」直接读取导入时保存的原图备份，与解混淆路径不同。

这种方式保留了原图的颜色分布与空间结构，因此混淆图即使经过有损压缩，也仍能恢复出可读的视觉轮廓；但它不是密码学意义上的加密。

### 浏览器端处理

- 像素任务在线程间通过 Web Worker 池并发执行；Worker 不可用时会退回同步处理。
- BMP 等大图的格式编码也会在 Worker 中处理，减少主线程阻塞。
- 使用 Canvas 池复用临时画布，并在页面隐藏或卸载时清理临时资源。
- 通过统一存储适配层在 Cache API 与 IndexedDB 之间自动选择后端；可在设置中手动切换并迁移当前缓存。
- 支持在解析图像时保留 Alpha 透明通道；输出 JPG / BMP 等无透明格式时按设置填充背景色。

### 界面与可访问性

- 样式由 `css/tokens.css` 中的设计令牌驱动，组件层尽量不硬编码颜色。
- 界面支持键盘焦点样式、ARIA 标签、可跳转到主内容区，以及 prefers-reduced-motion 适配。
- 图片列表与批量进度使用异步更新；当批量进度条离开视口时，会显示在 `.content-head` 下边框的停靠进度条。
- 多文件静态站点包含 `manifest.json` 与 `sw.js`，可安装为 PWA；单文件构建会移除 PWA 注册。

## 🌐 界面国际化（i18n）

所有界面文案（按钮、提示、日志、设置项、许可证页面等）都存放在 `i18n/` 目录的 JSON 语言文件中。程序启动时加载当前语言，切换语言无需刷新页面。

### 语言文件

| 文件 | 说明 |
| --- | --- |
| `i18n/zh-CN.json` | 简体中文（完整构建中的默认回退语言） |
| `i18n/en-US.json` | English |
| `i18n/template.json` | 自定义语言模板 |

新增内置语言时，在 `i18n/` 下添加名为 `<语言ID>.json` 的文件，并保证 `meta.id` 与文件名一致。默认构建会自动包含全部有效内置语言；也可以在构建时只选择部分语言，详见[构建语言选择](#构建语言选择)。

### 使用方式

1. **切换语言**：打开顶栏的语言菜单，选择内置语言或已导入的自定义语言，立即生效并自动记住选择。
2. **获取参考文件**：语言菜单中的「获取参考语言文件」会下载一份以英文为底稿、已替换好 `meta` 字段的 JSON 文件，可直接修改。
3. **导入自定义语言**：点击「导入语言文件」，选择一个或多个 `.json` 文件。自定义语言会保存在浏览器本地，刷新后仍可使用。
4. **删除自定义语言**：选中已导入的自定义语言（且当前语言为自定义语言）后，可使用删除入口移除。
5. **编辑内置语言**：通过本地 HTTP 服务器运行时，修改 `i18n/zh-CN.json` 或 `i18n/en-US.json` 后刷新页面即可生效。

### 语言文件格式

```json
{
  "meta": {
    "id": "my-lang",
    "name": "我的语言",
    "lang": "zh-CN",
    "author": "作者名",
    "fonts": {
      "ui": ["Segoe UI", "Microsoft YaHei UI", "sans-serif"],
      "mono": ["Cascadia Code", "Microsoft YaHei UI", "monospace"]
    }
  },
  "app": { "title": "图片混淆工具" },
  "common": { "encrypt": "混淆" }
}
```

- `meta.name` 必填，用于在语言菜单中显示；`meta.id` 缺省时使用文件名。
- `meta.lang` 会写入 `<html lang>`，同时影响中文、日文、韩文等 CJK 字形的语言区域选择，请填写正确的 BCP 47 语言代码。
- `meta.fonts.ui` 和 `meta.fonts.mono` 可选，分别指定该语言的界面字体与等宽字体，值为字体族名称数组，按优先级排列；可使用 `sans-serif`、`monospace`、`system-ui` 等通用族。省略时使用 `css/tokens.css` 中的默认字体栈；配置非法时语言文件会被拒绝导入。
- 字体顺序按字形逐个匹配，语言文件不会打包字体文件；请只填写系统已安装的字体并保留通用族回退。英文界面也可能显示中文文件名，等宽字体栈建议同时保留 CJK 回退，避免再次回退到 `NSimSun`。
- 嵌套键会展开为「段.键」形式；缺失的键会回退到 `zh-CN`。
- 日志文案按「功能 > 类型 > 动作」组织为 `log.<类型>.<动作>`；各类型的中文名放在 `label`，跨类型复用的文案放在 `log.common`。
- `{n}`、`{name}` 等占位符由程序替换，翻译时请保留占位符并调整语序。
- `js/i18n/builtin-langs.js` 是由 `i18n/*.json` 生成的构建文件，不入库；`pnpm gen-langs`、`pnpm dev`、`pnpm typecheck` 与 `pnpm build` 会自动生成。单文件与 `file://` 场景会使用该快照。

## 📂 项目文件结构

```plaintext
Image-obfuscation-tool/
├── .github/workflows/              # GitHub Actions：Pages、Windows 便携包、Android release 与平台检查
├── package.json                   # 依赖与构建脚本
├── pnpm-lock.yaml                 # 依赖锁定文件
├── pnpm-workspace.yaml            # pnpm 工作区与构建脚本许可配置
├── vite.config.js                 # Vite 开发服务器与多文件静态构建
├── index.html                     # 应用骨架与脚本加载顺序
├── css/
│   ├── reset.css                  # 基础重置与焦点样式
│   ├── tokens.css                 # 颜色、间距、圆角、字体等设计令牌
│   ├── layout.css                 # 桌面 / 移动外壳布局
│   ├── components.css             # 按钮、卡片、进度、日志等组件样式
│   └── responsive.css             # 响应式断点与移动端适配
├── js/
│   ├── cdn.js                     # CDN 加载与本地 / 内联回退
│   ├── app.js                     # 全局状态与批量操作
│   ├── events.js                  # DOMContentLoaded 事件绑定
│   ├── platform/
│   │   ├── windows/bridge.js      # Windows Tauri 原生文件桥接（网页端不启用）
│   │   └── android/bridge.js      # Android Tauri 原生文件桥接（网页端不启用）
│   ├── utils/                     # 常量、DOM 工具、日志、Canvas 池
│   ├── core/                      # 希尔伯特曲线、图像处理、存储适配
│   ├── io/                        # 文件导入、格式编码、缩略图、ZIP
│   ├── ui/                        # 预览、选择、筛选、进度、设置、日志窗口
│   └── i18n/                      # 国际化加载器与内联语言快照
├── i18n/                          # zh-CN.json / en-US.json / template.json
├── img/icons/                     # CSS mask 图标；favicon 子目录为图标素材
├── assets/                        # 第三方库本地副本（由 sync-assets 生成，不入库）
├── scripts/
│   ├── sync-assets.mjs            # 从 node_modules 同步第三方库到 assets/
│   ├── gen-builtin-langs.mjs      # 生成 js/i18n/builtin-langs.js
│   ├── i18n-build.mjs             # 内置语言发现、参数校验与快照生成
│   ├── build.mjs                  # 完整构建入口，解析 --langs 并串联构建步骤
│   ├── build-entry.js             # Vite 构建占位入口
│   ├── build-single.mjs           # 生成完全自包含的单文件 HTML
│   ├── package-windows.mjs        # 将 Windows EXE、外置 web/、README.md 与项目许可证组装为便携式 ZIP 与同名解压目录
│   └── zip-static.mjs             # 调用 7-Zip 打包静态站点
├── dist/                          # 本地构建产物（不入库）
├── src-tauri/                     # Tauri 2 Windows 与 Android 壳层；平台源码分层与配置对应关系见 src-tauri/README.md
├── server.py                      # 支持 gzip / no-cache 的本地静态服务器
├── sw.js                          # Service Worker
├── manifest.json                  # PWA 清单
├── favicon.svg                    # 网站图标
├── LICENSE                        # MIT 许可证
├── FAVICON-LICENSE.md             # Favicon 素材许可证说明
├── CC-BY-NC-SA-4.0-LICENSE        # CC BY-NC-SA 4.0 协议全文
├── README.md                      # 项目说明（便携包内同名原样包含）
├── .jscpd.json                    # 重复代码检测的范围与阈值
├── tsconfig.json                  # tsc --checkJs 配置（allowJs + checkJs + noEmit）
├── types/
│   └── globals.d.ts               # 跨文件全局声明与 Window 扩展（仅供类型检查）
└── .gitignore                     # Git 忽略规则
```

`assets/`、`js/i18n/builtin-langs.js`、`dist/` 与 `dev-docs/` 为生成或本地内容，不进入版本库。

## 开发与构建

### 常用脚本

| 命令 | 作用 |
| --- | --- |
| `pnpm install` | 安装依赖 |
| `pnpm sync-assets` | 将 Viewer.js、fflate、Pickr 复制到 `assets/` |
| `pnpm gen-langs` | 根据 `i18n/*.json` 重新生成内联语言快照 |
| `pnpm dev` | 启动 Vite 开发服务器（自动执行 `sync-assets`） |
| `pnpm build` | 生成多文件站点、单文件 HTML、ZIP 与 7z；可追加 `--langs` |
| `pnpm build:static` | 只构建 `dist/static` |
| `pnpm build:single` | 先构建静态站点，再生成 `dist/single/index.html` |
| `pnpm zip` | 将 `dist/static` 与 `server.py` 打包为 ZIP / 7z（`server.py` 只进压缩包，不写入 `dist/static`） |
| `pnpm typecheck` | 使用 `tsc --checkJs` 与 suggestion diagnostics 检查 `js/` 与 `sw.js`（不产出文件） |
| `pnpm check:duplicates` | 使用 jscpd 检查 JS / CSS 源码中的重复代码块 |
| `pnpm preview` | 预览 `dist/static`（默认监听 `0.0.0.0:4173`） |
| `pnpm windows:dev` | 启动 Vite 与 Tauri 桌面开发窗口 |
| `pnpm windows:test` | 运行 `src-tauri` 下的 Rust 单元测试 |
| `pnpm windows:build` | 构建 `dist/static`、不内嵌网页的 Windows EXE 与带外置 `web/`、`7z.dll` 的便携式 ZIP 及同名解压目录 |
| `pnpm windows:package` | 将已构建的 Windows EXE、`7z.dll` 和外置 `web/` 重新组装为便携式 ZIP 及同名解压目录 |

`pnpm build` 的流程为：同步第三方资源并生成语言快照，然后执行 `vite build`、单文件构建和压缩包构建。

`pnpm check:duplicates` 使用 `.jscpd.json` 中的配置扫描 `js/`、`scripts/`、`sw.js`、`vite.config.js` 与 `css/`。检测阈值为 50 tokens / 8 lines，当前检查结果为 0 个精确克隆；该门禁不替代语义审查，也不检测忽略标识符后的结构近似重复。生成的 `js/i18n/builtin-langs.js` 不参与检测。

`pnpm typecheck` 先用 `tsconfig.json`（`allowJs` + `checkJs` + `noEmit`）运行 `tsc`，再通过 `scripts/check-ts-suggestions.mjs` 检查 TypeScript Language Service 的 suggestion diagnostics（例如不写参数类型时 WebStorm 会显示的 TS7044，`tsc` 本身不会报出），不产出文件。跨文件共享的全局函数与 `window` 扩展声明集中在 `types/globals.d.ts`；检查使用非严格选项（`strict: false`）以兼容现有经典脚本，不改变构建方式。CI 在构建前执行同一检查。

### 构建语言选择

默认执行 `pnpm build` 会包含 `i18n/` 下全部内置语言。如需只打包部分语言，可以追加 `--langs` 参数：

```bash
pnpm build --langs zh-CN
pnpm build --langs zh-CN,en-US
pnpm build --langs=zh-CN,en-US
```

- 语言 ID 对应 `i18n/<ID>.json` 的文件名，不区分大小写；未知语言会让构建立即失败并列出可选语言。
- 语言筛选会同时作用于 `dist/static/i18n/`、`dist/static/js/i18n/builtin-langs.js`、单文件 HTML 的内嵌快照以及 `sw.js` 的预缓存清单。
- `i18n/template.json` 是语言导入模板，不属于内置语言，任何构建都会保留。
- 不传 `--langs` 时，如设置了 `BUILD_LANGS` 环境变量则使用它，否则包含全部内置语言；命令行参数优先于环境变量。
- `BUILD_LANGS` 也可配合 `pnpm build:static` / `pnpm build:single` 使用，以便在 CI 或自定义脚本中裁剪静态产物。
- 只选择部分语言时，源码中生成的 `js/i18n/builtin-langs.js` 仍保持全部语言快照（供开发和 `pnpm gen-langs` 使用），只有构建产物会被裁剪。
- 如果构建未包含 `zh-CN`，运行时回退语言会自动选用第一个可用内置语言；例如仅构建 `en-US` 时会以英文正常启动。

### 构建说明

- 多文件静态站点保留原目录结构，`js/`、`css/` 由 esbuild 压缩，`index.html` 由 html-minifier 处理；第三方库的版权注释会保留。
- 单文件构建会把样式、脚本、图标与第三方库内联到一个 HTML 文件，并移除 PWA 注册、manifest 与 apple-touch-icon。项目自身的图标、空状态插画和失败占位使用内联 SVG；favicon 与第三方 Pickr/Viewer 样式自带的图标仍以 data URI 内嵌。
- 静态站点打包依赖本机 7-Zip；脚本会探测常见安装位置，也可通过环境变量 `SEVEN_ZIP` 指定 `7z.exe`。
- `assets/` 是生成目录，不要手工修改；`pnpm dev` 与 `pnpm build` 会自动执行同步。
- 项目使用经典脚本而非 ES Module，`index.html` 底部的脚本加载顺序不可随意调整。
- 样式颜色、尺寸与层级优先使用 `tokens.css` 中的设计令牌；新增模块应放入对应目录，并保持中文注释与现有代码风格一致。

### CI 与部署

- 推送到 `main` 或从 `main` 手动触发 `workflow_dispatch` 时，GitHub Actions 执行依赖安装、类型检查和 `pnpm build:static`，上传 `static-web` artifact，并通过 `actions/upload-pages-artifact` 与 `actions/deploy-pages` 直接部署 `dist/static`。
- `.github/workflows/windows-portable.yml` 在推送到 `main` 或从 `main` 手动触发时，在 `windows-latest` 上执行类型检查、Rust 测试和便携式压缩包构建，并上传 `windows-portable` ZIP artifact。
- `.github/workflows/android-release.yml` 在推送到 `main` 或从 `main` 手动触发时，使用 `aarch64` 与 `x86_64` 目标构建 Android release APK，使用 `apksigner` 签名并验证 v2/v3 签名，上传 `android-release` artifact 及 `SHA256SUMS.txt`。
- Android release 签名依赖仓库 Secrets：`ANDROID_KEYSTORE_BASE64`、`ANDROID_KEYSTORE_PASSWORD`、`ANDROID_KEY_ALIAS`、`ANDROID_KEY_PASSWORD`。缺少任一 Secret 时工作流会直接失败，密钥文件不会写入仓库。
- 构建/打包工作流（Pages、Windows 便携包、Android release）仅在 `main` 分支执行，手动触发也必须选择 `main`。`.github/workflows/platform-check.yml` 是独立的质量检查工作流，仍在推送到 `main` / `dev`、Pull Request 和手动触发时运行 Windows Rust 测试与 Android 目标编译检查。
- 仓库的 Pages 来源必须设为 **GitHub Actions**（`Settings → Pages → Build and deployment → Source`），发布内容来自 Actions 上传的 Pages artifact，不写入仓库。
- Web 的 CI 不生成单文件 HTML 或站点 ZIP/7z；Windows 便携包和 Android release APK 分别由上述构建工作流生成并上传 artifact，不创建 GitHub Release。
- 构建工作流使用 Node.js 26；本地使用其他受支持版本即可。

## 注意事项

- 混淆算法不是加密算法：它不提供密钥、口令保护或抗分析安全性，不应作为敏感数据的唯一保护措施。
- 仅建议解混淆本工具生成的混淆图片；其他工具或随机打乱后的图片无法保证恢复结果。
- PNG / WebP 导入时按图像解码结果处理透明通道；输出 JPG / BMP 等格式时会使用设置中的背景色填充透明区域。
- 大分辨率图片会显著增加内存占用与处理时间；超大图建议先拆分，或使用性能更好的设备处理。
- 网页端的图片缓存属于当前会话的临时数据：初始化、正常刷新或关闭页面时，旧缓存会被清理；网页端的界面偏好与自定义语言保存在 `localStorage`，可在设置中清除配置。桌面端配置与缓存位置见上方 Windows 桌面端说明。
- 应使用支持现代 Web API（Web Worker、Canvas、Cache API / IndexedDB 等）的浏览器，不支持 IE 等老旧浏览器。
- 多文件站点部署时需要保证 `assets/` 中的第三方库可访问；使用单文件产物时无需此目录。

## 开发声明

本项目核心代码主要使用 AI 辅助开发，用于技术学习、算法验证和开源交流。代码与实现思路公开，欢迎查看、验证和提出改进。

## 免责声明

本工具仅供技术交流、学习研究和个人隐私临时处理使用。使用者应遵守当地法律法规，不得将本工具用于违法违规、商业侵权、隐私窃取或恶意篡改等用途。因使用本工具产生的责任由使用者自行承担，项目作者不承担连带责任。

## 📄 开源许可证

本项目源代码与文档采用 **MIT License**，可自由使用、修改和分发，但需保留原始版权声明。详见 [LICENSE](LICENSE)。

根目录的 `favicon.svg` 以及 `img/icons/favicon/` 下的全部 PNG、ICO、SVG 素材采用 **CC BY-NC-SA 4.0** 协议，详见 [FAVICON-LICENSE.md](FAVICON-LICENSE.md) 与 [协议全文](CC-BY-NC-SA-4.0-LICENSE)。这些素材的授权条款为：

- **署名（BY）**：需给出适当署名、提供协议链接，并说明是否作出修改。
- **非商业性使用（NC）**：不得将素材用于商业目的。
- **相同方式共享（SA）**：修改后的素材需以相同协议分发。

除上述 Favicon 素材外，源代码、文档以及 `img/icons/` 下的其他图标仍适用 MIT License。

## 📦第三方依赖

### 运行时依赖

| 库 | 版本 | 用途 | 许可证 |
| --- | --- | --- | --- |
| [ViewerJS](https://github.com/fengyuanchen/viewerjs) | 1.15.2 | 图片预览、缩放、旋转、翻转与播放 | MIT |
| [fflate](https://github.com/101arrowz/fflate) | 0.8.4 | 网页端 ZIP 压缩与解压缩 | MIT |
| [Pickr](https://github.com/Simonwep/pickr) | 1.10.3 | 颜色选择器 | MIT |
| [7-Zip](https://www.7-zip.org/)（桌面端 `7z.dll`） | 26.07 | 桌面端归档解压与 ZIP 导出打包 | GNU LGPL 2.1+、unRAR 限制、BSD 3-clause / BSD 2-clause |

### 构建依赖

| 包 | 用途 | 许可证 |
| --- | --- | --- |
| [Vite](https://vite.dev/) | 开发服务器与静态构建驱动 | MIT |
| [esbuild](https://esbuild.github.io/) | JavaScript / CSS 压缩转换 | MIT |
| [html-minifier](https://github.com/j9t/html-minifier) | HTML 压缩清理 | MIT |
| [jscpd](https://github.com/kucherenko/jscpd) | 重复代码自动检测 | MIT |
| [TypeScript](https://www.typescriptlang.org/) | 通过 `tsc --checkJs` 对 JS 源码做静态检查 | Apache-2.0 |

各依赖的许可证文件随 `node_modules` 安装；多文件产物会在 `assets/*/LICENSE` 中保留第三方库的许可信息。
