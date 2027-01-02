//! Windows 平台层。
//!
//! 该模块只在 `target_os = "windows"` 下编译，负责 Windows 窗口、`iotweb` 协议、
//! 会话与导出、本机媒体服务，以及 7-Zip 和窗口主题辅助逻辑。

mod commands;
mod files;
mod media_server;
mod session;
mod sevenzip;
#[cfg(test)]
mod tests;
mod web;
mod window;

use session::{create_session, SessionState};
use tauri::Manager;
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
use web::{resolve_web_root_for_executable, serve_web_request, web_response, WEB_PROTOCOL};
use window::create_main_window;

/// 构建并运行 Windows Tauri 应用。
pub(crate) fn run() {
    // 发布版必须从 EXE 同级的 web/ 读取网页；开发模式继续使用 beforeDevCommand 启动的 Vite。
    let (web_root, startup_error) = if tauri::is_dev() {
        (None, None)
    } else {
        match std::env::current_exe()
            .map_err(|error| format!("startup: current executable: {error}"))
            .and_then(|executable| resolve_web_root_for_executable(&executable))
        {
            Ok(root) => (Some(root), None),
            Err(error) => (None, Some(error)),
        }
    };
    let protocol_root = web_root;

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .register_uri_scheme_protocol(WEB_PROTOCOL, move |_context, request| {
            match protocol_root.as_deref() {
                Some(root) => serve_web_request(root, &request),
                None => web_response(
                    tauri::http::StatusCode::NOT_FOUND,
                    "text/plain; charset=utf-8",
                    b"Web resources are unavailable".to_vec(),
                ),
            }
        })
        .setup(move |app| {
            if let Some(message) = startup_error {
                app.handle()
                    .dialog()
                    .message(message)
                    .title("图片混淆工具")
                    .kind(MessageDialogKind::Error)
                    .blocking_show();
                app.handle().exit(1);
                return Ok(());
            }
            let session = create_session().map_err(std::io::Error::other)?;
            let config = session.read_config();
            if !session.config_path.exists() {
                session
                    .save_config(config.clone())
                    .map_err(std::io::Error::other)?;
            }
            app.manage(session);
            let media_base = media_server::start(app.handle().clone()).unwrap_or_else(|error| {
                eprintln!("Failed to start local media server, falling back to IPC: {error}");
                String::new()
            });
            create_main_window(app, &config, &media_base)?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::windows_inspect_paths,
            commands::windows_extract_archive,
            commands::windows_read_image_original,
            commands::windows_original_stamps,
            commands::windows_write_image_derived,
            commands::windows_read_image_derived,
            commands::windows_delete_image_derived,
            commands::windows_delete_image,
            commands::windows_clear_session,
            commands::windows_session_usage,
            commands::windows_save_config,
            commands::windows_confirm,
            commands::windows_open_external,
            commands::windows_set_window_theme,
            commands::windows_set_window_title,
            commands::windows_export_begin,
            commands::windows_export_stage,
            commands::windows_export_finish,
            commands::windows_export_cancel,
            commands::windows_write_save_target,
            commands::windows_cancel_save_target,
            commands::windows_prepare_save_in_folder,
            commands::windows_release_folder,
            commands::windows_pick_import_files,
            commands::windows_pick_save_file,
            commands::windows_pick_save_folder,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|app_handle, event| {
        if matches!(event, tauri::RunEvent::Exit) {
            if let Some(session) = app_handle.try_state::<SessionState>() {
                session.cleanup();
            }
        }
    });
}
