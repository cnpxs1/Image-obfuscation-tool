//! Android 平台层。
//!
//! Android 使用原生 SAF 文件桥接；与文件选择相关的 Rust 命令位于 `files.rs`，
//! Kotlin 端位于 `gen/android/.../AndroidFilesPlugin.kt`。

mod files;

/// 构建并运行 Android Tauri 应用。
pub(crate) fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(files::init())
        .append_invoke_initialization_script("window.__APP_PLATFORM__ = 'android';")
        .invoke_handler(tauri::generate_handler![
            files::android_pick_documents,
            files::android_save_document,
            files::android_write_document,
            files::android_write_download,
            files::android_move_to_background,
            files::android_open_external,
        ]);

    builder
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
