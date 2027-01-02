# Tauri 后端结构

`src-tauri` 目前提供 Windows 桌面端与 Android 移动端支持。`src/platform` 按目标操作系统隔离实现，各系统内部再按职责拆分，避免把不同系统的兼容逻辑堆在同一个文件里。

## 源码分层

```text
src/
├── lib.rs                         # 应用入口：声明 platform 并按 target_os 分派
├── main.rs                        # 可执行文件入口
└── platform/
    ├── mod.rs                     # 按 target_os 选择 windows / android
    ├── windows/                   # Windows 平台层，仅在 target_os = "windows" 下编译
    │   ├── mod.rs                 # Tauri Builder、Windows 命令注册、启动与退出清理
    │   ├── commands.rs            # windows_* IPC 命令、外部浏览器、窗口主题与标题
    │   ├── session.rs             # SessionState：图片会话、归档解压、导出与配置
    │   ├── files.rs               # 导入分类、文件头/MIME 检测、文件名与路径工具
    │   ├── web.rs                 # iotweb 协议、web 根目录校验与静态文件响应
    │   ├── window.rs              # 主窗口创建、WebView2 参数与启动脚本注入
    │   ├── media_server.rs        # 本机回环媒体服务（大图读取）
    │   ├── sevenzip.rs            # 7z.dll 最小封装
    │   ├── config_shim.js         # 注入 WebView 的启动配置脚本
    │   └── tests.rs               # Windows 会话、导出、协议与 7-Zip 集成测试
    └── android/                   # Android 平台层，仅在 target_os = "android" 下编译
        ├── mod.rs                 # Android Builder、插件与命令注册
        └── files.rs               # Android SAF 文件桥接与 android_* 命令
```

`platform/windows` 与 `platform/android` 是按操作系统互斥的编译边界：Android 构建不会编译 Windows 会话、`iotweb` 协议和 7z.dll 封装；Windows 构建也不会编译 Android 原生插件。两套实现内部的系统专属代码不再保留 `cfg(not(windows))` 等无意义分支。

Windows 与 Android 启动时都会显式注入 `window.__APP_PLATFORM__`（分别为 `windows` / `android`），前端桥接只按该标识启用，不再使用“非 Android 即 Windows”的推断。Windows IPC 命令前缀为 `windows_*`，Android 为 `android_*`；前端桥接分别位于 `js/platform/windows/bridge.js` 与 `js/platform/android/bridge.js`。

## 平台配置与对应文件

| 平台 | Tauri 配置 | 能力配置 | 原生端与前端桥接 |
| --- | --- | --- | --- |
| Windows | `tauri.conf.json` | `capabilities/default.json` | `platform/windows/*`、`resources/7zip/7z.dll`、`../js/platform/windows/bridge.js` |
| Android | `tauri.android.conf.json` | `capabilities/default.json` + `capabilities/android.json` | `platform/android/*`、`gen/android/app/src/main/java/com/cnpxs1/imageobfuscation/*`、`../js/platform/android/bridge.js` |

`capabilities/default.json` 不带 `platforms` 限制，是两个平台共用的基础能力；Android 额外加载 `capabilities/android.json` 中的 dialog / fs 权限。

`gen/android` 是 Tauri 生成的 Android Gradle 工程；其中手工维护的定制代码主要是 `AndroidFilesPlugin.kt`（SAF 文件选择与输出流写入）和 `MainActivity.kt`（edge-to-edge 安全区适配）。Rust 侧在 `platform/android/files.rs` 通过 `register_android_plugin` 注册同名 Kotlin 类，修改插件名或命令名时需同步两端。

`empty-web/` 是 Windows 端外置 `web/` 模式的占位 `frontendDist`；Windows 发布版运行时从 EXE 同级 `web/` 读取页面，不内嵌网页。`gen/schemas` 是按 `.gitignore` 忽略的生成目录。

## 常见修改入口

| 需要修改的内容 | 位置 |
| --- | --- |
| Windows 会话、配置、导出暂存与清理 | `platform/windows/session.rs` |
| Windows Tauri 命令、窗口主题、外部链接 | `platform/windows/commands.rs` |
| Windows 主窗口与 WebView2 启动参数 | `platform/windows/window.rs` |
| `iotweb` 协议与静态资源校验 | `platform/windows/web.rs` |
| Windows 本机媒体服务 | `platform/windows/media_server.rs` |
| 7z.dll 归档封装 | `platform/windows/sevenzip.rs` |
| Windows 启动配置注入 | `platform/windows/config_shim.js` |
| Android Builder、插件与命令注册 | `platform/android/mod.rs` |
| Android 原生文件桥接（Rust 侧） | `platform/android/files.rs` |
| Android 原生文件桥接（Kotlin 侧） | `gen/android/app/src/main/java/com/cnpxs1/imageobfuscation/AndroidFilesPlugin.kt` |

## 维护约定

- 平台专属实现放在对应系统目录；Windows 模块内直接使用 Windows API，不再在 `platform/windows` 中保留其它桌面系统的回退分支。
- 新增平台时，在 `platform/<os>` 下建立模块，并在 `platform/mod.rs` 与 `src/lib.rs` 增加 `target_os` 分派；不要把新系统代码塞进 `windows` 或 `android` 目录。
- Tauri 命令在对应系统入口的 `generate_handler!` 中注册。新增 Windows 命令时同步 `platform/windows/mod.rs`；新增 Android 命令时同步 `platform/android/mod.rs` 与 `files.rs`。
- 修改命令名、权限或能力时，同时检查对应的 `capabilities/*.json` 和前端桥接文件。
- 平台专属依赖使用 `[target.'cfg(target_os = "…")'.dependencies]` 声明，不要放进通用依赖表。
- `platform/mod.rs` 对未支持目标使用 `compile_error!`；新增平台时必须同步更新该限制。
- `window.rs` 使用 `include_str!("config_shim.js")` 内联启动脚本，`config_shim.js` 必须与该文件保持同级。
- 测试 fixture 通过 `CARGO_MANIFEST_DIR` 定位，模块移动后无需改写 `tests/fixtures` 路径。

## 检查命令

在仓库根目录执行：

```powershell
cargo fmt --all --manifest-path src-tauri/Cargo.toml --check
cargo check --locked --manifest-path src-tauri/Cargo.toml
cargo test --locked --manifest-path src-tauri/Cargo.toml --lib
```

Android 目标检查需要本机已配置 Android SDK/NDK 与对应 Rust 目标：

```powershell
cargo check --locked --manifest-path src-tauri/Cargo.toml --target aarch64-linux-android --lib
```

以上检查只验证 Rust 编译与测试，不生成 APK。完整的 Android release APK 由 `.github/workflows/android-release.yml` 在 `main` 推送或从 `main` 手动触发时使用 `pnpm tauri android build --apk --ci --target aarch64 x86_64` 构建、签名并上传 artifact；需要在仓库配置 `ANDROID_KEYSTORE_BASE64`、`ANDROID_KEYSTORE_PASSWORD`、`ANDROID_KEY_ALIAS`、`ANDROID_KEY_PASSWORD` 四个 GitHub Secrets。

`.github/workflows/platform-check.yml` 作为质量检查工作流，仍会在 `main` / `dev` 推送、Pull Request 和手动触发时执行 Windows Rust 测试与 Android 目标检查；修改平台边界后应同步检查该工作流。
