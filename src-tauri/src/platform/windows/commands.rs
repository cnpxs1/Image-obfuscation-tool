//! Windows 端 Tauri 命令及窗口、外部链接辅助。

use std::collections::{BTreeMap, HashMap};

use percent_encoding::percent_decode_str;
use tauri::{
    ipc::{Request, Response},
    AppHandle, Manager, State,
};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

use super::files::{raw_body, raw_header, ImportEntry, SaveTarget, Usage, ARCHIVE_EXTENSIONS};
use super::session::{DerivedKind, SessionState};

#[tauri::command]
pub(super) fn windows_inspect_paths(
    paths: Vec<String>,
    session: State<'_, SessionState>,
) -> Result<Vec<ImportEntry>, String> {
    session.inspect_paths(&paths)
}

#[tauri::command]
pub(super) async fn windows_extract_archive(
    token: String,
    app: AppHandle,
) -> Result<Vec<ImportEntry>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let session = app.state::<SessionState>();
        session.extract_archive(&token)
    })
    .await
    .map_err(|error| format!("ARCHIVE_EXTRACT_FAILED:{error}"))?
}

#[tauri::command(async)]
pub(super) fn windows_read_image_original(
    image_id: String,
    session: State<'_, SessionState>,
) -> Result<Response, String> {
    Ok(Response::new(session.read_original(&image_id)?))
}

#[tauri::command(async)]
pub(super) fn windows_original_stamps(
    image_ids: Vec<String>,
    session: State<'_, SessionState>,
) -> Result<HashMap<String, Option<String>>, String> {
    let mut stamps = HashMap::with_capacity(image_ids.len());
    for image_id in image_ids {
        let stamp = session.original_stamp(&image_id);
        stamps.insert(image_id, stamp);
    }
    Ok(stamps)
}

#[tauri::command(async)]
pub(super) fn windows_write_image_derived(
    request: Request<'_>,
    session: State<'_, SessionState>,
) -> Result<(), String> {
    let image_id = raw_header(&request, "x-image-id")?;
    let kind = DerivedKind::parse(raw_header(&request, "x-derived-kind")?)?;
    session.write_image_derived(image_id, kind, raw_body(&request)?)
}

#[tauri::command(async)]
pub(super) fn windows_read_image_derived(
    image_id: String,
    kind: String,
    session: State<'_, SessionState>,
) -> Result<Response, String> {
    let kind = DerivedKind::parse(&kind)?;
    match session.read_image_derived(&image_id, kind)? {
        Some(bytes) => Ok(Response::new(bytes)),
        None => Ok(Response::new(Vec::new())),
    }
}

#[tauri::command(async)]
pub(super) fn windows_delete_image_derived(
    image_id: String,
    kind: String,
    session: State<'_, SessionState>,
) -> Result<(), String> {
    session.delete_image_derived(&image_id, DerivedKind::parse(&kind)?)
}

#[tauri::command(async)]
pub(super) fn windows_delete_image(
    image_id: String,
    session: State<'_, SessionState>,
) -> Result<(), String> {
    session.delete_image(&image_id)
}

#[tauri::command(async)]
pub(super) fn windows_clear_session(session: State<'_, SessionState>) -> Result<(), String> {
    session.clear_session()
}

#[tauri::command(async)]
pub(super) fn windows_session_usage(session: State<'_, SessionState>) -> Result<Usage, String> {
    session.session_usage()
}

#[tauri::command]
pub(super) fn windows_save_config(
    config: BTreeMap<String, String>,
    session: State<'_, SessionState>,
) -> Result<(), String> {
    session.save_config(config)
}

#[tauri::command]
pub(super) async fn windows_confirm(
    app: AppHandle,
    title: String,
    message: String,
    ok_label: String,
    cancel_label: String,
) -> Result<bool, String> {
    let (sender, mut receiver) = tauri::async_runtime::channel::<bool>(1);
    let builder = app
        .dialog()
        .message(message)
        .title(title)
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(ok_label, cancel_label));
    let builder = match app.get_webview_window("main") {
        Some(window) => builder.parent(&window),
        None => builder,
    };
    builder.show(move |confirmed| {
        let _ = sender.blocking_send(confirmed);
    });
    receiver
        .recv()
        .await
        .ok_or_else(|| "DIALOG_UNAVAILABLE:".to_string())
}

pub(super) fn validate_external_url(url: &str) -> Result<tauri::Url, String> {
    let parsed =
        tauri::Url::parse(url).map_err(|error| format!("OPEN_EXTERNAL_INVALID_URL:{error}"))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("OPEN_EXTERNAL_UNSUPPORTED:".to_string());
    }
    Ok(parsed)
}

pub(super) fn parse_color_ref(value: &str) -> Result<u32, String> {
    let hex = value
        .trim()
        .strip_prefix('#')
        .ok_or_else(|| "WINDOW_THEME_FAILED:invalid-color".to_string())?;
    if hex.len() != 6 || !hex.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err("WINDOW_THEME_FAILED:invalid-color".to_string());
    }
    let red = u32::from_str_radix(&hex[0..2], 16)
        .map_err(|_| "WINDOW_THEME_FAILED:invalid-color".to_string())?;
    let green = u32::from_str_radix(&hex[2..4], 16)
        .map_err(|_| "WINDOW_THEME_FAILED:invalid-color".to_string())?;
    let blue = u32::from_str_radix(&hex[4..6], 16)
        .map_err(|_| "WINDOW_THEME_FAILED:invalid-color".to_string())?;
    Ok(red | (green << 8) | (blue << 16))
}

pub(super) fn open_system_browser(url: &str) -> Result<(), String> {
    #[link(name = "shell32")]
    extern "system" {
        fn ShellExecuteW(
            hwnd: *mut std::ffi::c_void,
            operation: *const u16,
            file: *const u16,
            parameters: *const u16,
            directory: *const u16,
            show_cmd: i32,
        ) -> isize;
    }
    let operation: Vec<u16> = "open".encode_utf16().chain(Some(0)).collect();
    let target: Vec<u16> = url.encode_utf16().chain(Some(0)).collect();
    let result = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            operation.as_ptr(),
            target.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            1,
        )
    };
    if result > 32 {
        Ok(())
    } else {
        Err(format!(
            "OPEN_EXTERNAL_FAILED:ShellExecuteW returned {result}"
        ))
    }
}

#[tauri::command]
pub(super) fn windows_open_external(url: String) -> Result<(), String> {
    let parsed = validate_external_url(&url)?;
    open_system_browser(parsed.as_str())
}

pub(super) fn apply_windows_title_bar_colors(
    window: &tauri::WebviewWindow,
    background: u32,
    foreground: u32,
    border: u32,
) -> Result<(), String> {
    #[link(name = "dwmapi")]
    extern "system" {
        fn DwmSetWindowAttribute(
            hwnd: *mut std::ffi::c_void,
            attribute: u32,
            value: *const std::ffi::c_void,
            size: u32,
        ) -> i32;
    }
    let hwnd = window
        .hwnd()
        .map_err(|error| format!("WINDOW_THEME_FAILED:{error}"))?
        .0;
    // Windows 11 支持自定义标题栏/边框/文字颜色；Windows 10 会忽略这些属性，
    // 此时窗口仍由 set_theme 切换亮暗标题栏。
    for (attribute, color) in [(35u32, background), (36, foreground), (34, border)] {
        let value = color;
        let _ = unsafe {
            DwmSetWindowAttribute(
                hwnd,
                attribute,
                (&value as *const u32).cast(),
                size_of::<u32>() as u32,
            )
        };
    }
    Ok(())
}

#[tauri::command]
pub(super) fn windows_set_window_theme(
    app: AppHandle,
    theme: String,
    background: String,
    foreground: String,
    border: String,
) -> Result<(), String> {
    let window_theme = match theme.as_str() {
        "dark" => Some(tauri::Theme::Dark),
        "light" => Some(tauri::Theme::Light),
        "system" => None,
        _ => return Err("WINDOW_THEME_FAILED:unknown-theme".to_string()),
    };
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "WINDOW_THEME_FAILED:main-window-missing".to_string())?;
    window
        .set_theme(window_theme)
        .map_err(|error| format!("WINDOW_THEME_FAILED:{error}"))?;
    let background = parse_color_ref(&background)?;
    let foreground = parse_color_ref(&foreground)?;
    let border = parse_color_ref(&border)?;
    apply_windows_title_bar_colors(&window, background, foreground, border)?;
    Ok(())
}

#[tauri::command]
pub(super) fn windows_set_window_title(app: AppHandle, title: String) -> Result<(), String> {
    let title = title.trim();
    if title.is_empty() {
        return Err("WINDOW_TITLE_FAILED:empty-title".to_string());
    }
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "WINDOW_TITLE_FAILED:main-window-missing".to_string())?;
    window
        .set_title(title)
        .map_err(|error| format!("WINDOW_TITLE_FAILED:{error}"))
}

#[tauri::command]
pub(super) fn windows_export_begin(
    save_token: String,
    compression_method: Option<u32>,
    session: State<'_, SessionState>,
) -> Result<String, String> {
    session.begin_export(&save_token, compression_method)
}

#[tauri::command]
pub(super) fn windows_export_stage(
    request: Request<'_>,
    session: State<'_, SessionState>,
) -> Result<(), String> {
    let export_token = raw_header(&request, "x-export-token")?;
    let image_id = raw_header(&request, "x-image-id")?;
    let encoded_name = raw_header(&request, "x-entry-name")?;
    let decoded_name = percent_decode_str(encoded_name)
        .decode_utf8()
        .map_err(|_| "EXPORT_STAGE_FAILED:invalid export entry name encoding".to_string())?;
    session.stage_export(
        export_token,
        image_id,
        decoded_name.as_ref(),
        raw_body(&request)?,
    )
}

#[tauri::command]
pub(super) async fn windows_export_finish(
    export_token: String,
    app: AppHandle,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let session = app.state::<SessionState>();
        session.finish_export(&export_token)
    })
    .await
    .map_err(|error| format!("EXPORT_PACK_FAILED:{error}"))?
}

#[tauri::command]
pub(super) fn windows_export_cancel(
    export_token: String,
    session: State<'_, SessionState>,
) -> Result<(), String> {
    session.cancel_export(&export_token)
}

#[tauri::command]
pub(super) fn windows_write_save_target(
    request: Request<'_>,
    session: State<'_, SessionState>,
) -> Result<(), String> {
    let token = raw_header(&request, "x-save-token")?;
    session.write_save_target(token, raw_body(&request)?)
}

#[tauri::command]
pub(super) fn windows_cancel_save_target(
    token: String,
    session: State<'_, SessionState>,
) -> Result<(), String> {
    session.cancel_save_target(&token)
}

#[tauri::command]
pub(super) fn windows_prepare_save_in_folder(
    folder_token: String,
    file_name: String,
    session: State<'_, SessionState>,
) -> Result<SaveTarget, String> {
    session.prepare_save_in_folder(&folder_token, &file_name)
}

#[tauri::command]
pub(super) fn windows_release_folder(
    folder_token: String,
    session: State<'_, SessionState>,
) -> Result<(), String> {
    session.release_folder(&folder_token)
}

#[tauri::command]
pub(super) async fn windows_pick_import_files(
    app: AppHandle,
    title: String,
    filter_name: String,
) -> Result<Vec<String>, String> {
    let (sender, mut receiver) =
        tauri::async_runtime::channel::<Option<Vec<tauri_plugin_dialog::FilePath>>>(1);
    let mut extensions = vec!["png", "jpg", "jpeg", "gif", "bmp", "webp"];
    extensions.extend(ARCHIVE_EXTENSIONS);
    app.dialog()
        .file()
        .set_title(title)
        .add_filter(filter_name, &extensions)
        .pick_files(move |paths| {
            let _ = sender.blocking_send(paths);
        });
    let picked = receiver
        .recv()
        .await
        .ok_or_else(|| "DIALOG_UNAVAILABLE:".to_string())?;
    Ok(picked
        .unwrap_or_default()
        .into_iter()
        .filter_map(|path| path.into_path().ok())
        .map(|path| path.to_string_lossy().into_owned())
        .collect())
}

#[tauri::command]
pub(super) async fn windows_pick_save_file(
    app: AppHandle,
    title: String,
    suggested_name: String,
    filter_name: String,
    extensions: Vec<String>,
    session: State<'_, SessionState>,
) -> Result<Option<SaveTarget>, String> {
    let extensions: Vec<String> = extensions
        .into_iter()
        .map(|extension| extension.trim_start_matches('.').to_ascii_lowercase())
        .filter(|extension| !extension.is_empty())
        .collect();
    if extensions.is_empty() {
        return Err("INVALID_FILTER:".to_string());
    }
    let extension_refs: Vec<&str> = extensions.iter().map(String::as_str).collect();
    let (sender, mut receiver) =
        tauri::async_runtime::channel::<Option<tauri_plugin_dialog::FilePath>>(1);
    app.dialog()
        .file()
        .set_title(title)
        .set_file_name(suggested_name)
        .add_filter(filter_name, &extension_refs)
        .save_file(move |path| {
            let _ = sender.blocking_send(path);
        });
    let picked = receiver
        .recv()
        .await
        .ok_or_else(|| "DIALOG_UNAVAILABLE:".to_string())?;
    let Some(path) = picked.and_then(|path| path.into_path().ok()) else {
        return Ok(None);
    };
    Ok(Some(session.create_save_target(path)?))
}

#[tauri::command]
pub(super) async fn windows_pick_save_folder(
    app: AppHandle,
    title: String,
    session: State<'_, SessionState>,
) -> Result<Option<String>, String> {
    let (sender, mut receiver) =
        tauri::async_runtime::channel::<Option<tauri_plugin_dialog::FilePath>>(1);
    app.dialog()
        .file()
        .set_title(title)
        .pick_folder(move |path| {
            let _ = sender.blocking_send(path);
        });
    let picked = receiver
        .recv()
        .await
        .ok_or_else(|| "DIALOG_UNAVAILABLE:".to_string())?;
    let Some(path) = picked.and_then(|path| path.into_path().ok()) else {
        return Ok(None);
    };
    Ok(Some(session.create_folder_target(path)?))
}
