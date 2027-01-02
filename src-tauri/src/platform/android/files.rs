//! Android 系统文件选择器桥接。
//!
//! Kotlin 侧通过 Storage Access Framework 打开系统文档选择器，并把 content:// URI
//! 及其显示名称、大小和 MIME 返回给 Rust；读取由官方 fs 插件的 ContentResolver
//! 文件描述符通道完成，写入则由 Kotlin 原生输出流完成，并在目标不可写时回退到
//! MediaStore 系统下载目录。

use std::{
    fs,
    path::PathBuf,
    sync::atomic::{AtomicU64, Ordering},
};

use percent_encoding::percent_decode_str;
use serde::{Deserialize, Serialize};
use tauri::{
    ipc::{InvokeBody, Request},
    plugin::{Builder, PluginHandle, TauriPlugin},
    AppHandle, Manager, Runtime,
};

static SAVE_TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

/// 已注册的 Android 原生插件句柄。
pub struct AndroidFiles<R: Runtime>(PluginHandle<R>);

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AndroidPickedFile {
    pub uri: String,
    pub name: String,
    pub size: u64,
    pub mime: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AndroidSavedFile {
    pub uri: String,
    pub name: String,
    #[serde(default)]
    pub writable: Option<bool>,
}

#[derive(Deserialize)]
struct PickResponse {
    #[serde(default)]
    files: Vec<AndroidPickedFile>,
}

#[derive(Serialize, Default)]
struct EmptyArgs {}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SaveDocumentArgs {
    file_name: String,
    mime_type: String,
}

#[derive(Deserialize)]
struct SaveResponse {
    #[serde(default)]
    file: Option<AndroidSavedFile>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WriteDocumentArgs {
    uri: String,
    path: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WriteDownloadArgs {
    file_name: String,
    mime_type: String,
    path: String,
}

#[derive(Serialize)]
struct OpenExternalArgs {
    url: String,
}

#[derive(Deserialize)]
struct WriteDocumentResponse {
    #[serde(default)]
    written: u64,
}

#[derive(Deserialize)]
struct EmptyResponse {}

/// 注册 Android 原生文件插件。该插件只在 Android 构建中编译。
pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("android-files")
        .setup(|app, api| {
            let handle =
                api.register_android_plugin("com.cnpxs1.imageobfuscation", "AndroidFilesPlugin")?;
            app.manage(AndroidFiles(handle));
            Ok(())
        })
        .build()
}

#[tauri::command]
pub async fn android_pick_documents(app: AppHandle) -> Result<Vec<AndroidPickedFile>, String> {
    let handle = app.state::<AndroidFiles<tauri::Wry>>().0.clone();
    handle
        .run_mobile_plugin_async::<PickResponse>("pickDocuments", EmptyArgs::default())
        .await
        .map(|response| response.files)
        .map_err(|error| format!("ANDROID_PICK_FAILED:{error}"))
}

#[tauri::command]
pub async fn android_save_document(
    app: AppHandle,
    file_name: String,
    mime_type: String,
) -> Result<Option<AndroidSavedFile>, String> {
    let handle = app.state::<AndroidFiles<tauri::Wry>>().0.clone();
    let args = SaveDocumentArgs {
        file_name,
        mime_type,
    };
    handle
        .run_mobile_plugin_async::<SaveResponse>("saveDocument", args)
        .await
        .map(|response| response.file)
        .map_err(|error| format!("ANDROID_SAVE_FAILED:{error}"))
}

fn decode_header(request: &Request<'_>, header: &str, error_code: &str) -> Result<String, String> {
    let value = request
        .headers()
        .get(header)
        .ok_or_else(|| error_code.to_string())?
        .to_str()
        .map_err(|_| error_code.to_string())?;
    percent_decode_str(value)
        .decode_utf8()
        .map(|value| value.into_owned())
        .map_err(|_| error_code.to_string())
}

/// 把 WebView 传来的字节暂存到应用缓存，供 Kotlin 原生复制线程使用。
/// 同时兼容原始 IPC 字节体和 JSON 数字数组两种 invoke 形态。
fn stage_request_body(app: &AppHandle, request: &Request<'_>) -> Result<(PathBuf, u64), String> {
    let cache_dir = app
        .path()
        .app_cache_dir()
        .map_err(|error| format!("ANDROID_WRITE_CACHE:{error}"))?;
    fs::create_dir_all(&cache_dir).map_err(|error| format!("ANDROID_WRITE_CACHE:{error}"))?;
    let sequence = SAVE_TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let temp_path = cache_dir.join(format!(
        "document-save-{}-{sequence}.tmp",
        std::process::id()
    ));
    let expected_len = match request.body() {
        InvokeBody::Raw(data) => {
            if data.is_empty() {
                return Err("ANDROID_WRITE_EMPTY_BODY".to_string());
            }
            let len = data.len() as u64;
            fs::write(&temp_path, data).map_err(|error| format!("ANDROID_WRITE_CACHE:{error}"))?;
            len
        }
        InvokeBody::Json(serde_json::Value::Array(values)) => {
            if values.is_empty() {
                return Err("ANDROID_WRITE_EMPTY_BODY".to_string());
            }
            let mut bytes = Vec::with_capacity(values.len());
            for value in values {
                let byte = value
                    .as_u64()
                    .and_then(|value| u8::try_from(value).ok())
                    .ok_or_else(|| "ANDROID_WRITE_INVALID_BYTE".to_string())?;
                bytes.push(byte);
            }
            let len = bytes.len() as u64;
            fs::write(&temp_path, &bytes)
                .map_err(|error| format!("ANDROID_WRITE_CACHE:{error}"))?;
            len
        }
        _ => return Err("ANDROID_WRITE_INVALID_BODY".to_string()),
    };
    Ok((temp_path, expected_len))
}

fn verify_written(response: WriteDocumentResponse, expected_len: u64) -> Result<u64, String> {
    if response.written != expected_len {
        return Err(format!(
            "ANDROID_WRITE_INCOMPLETE:{} of {} bytes",
            response.written, expected_len
        ));
    }
    Ok(response.written)
}

/// 将暂存字节写入系统保存面板选择的 content:// URI。
#[tauri::command]
pub async fn android_write_document(app: AppHandle, request: Request<'_>) -> Result<u64, String> {
    let uri = decode_header(&request, "x-document-uri", "ANDROID_WRITE_INVALID_URI")?;
    let (temp_path, expected_len) = stage_request_body(&app, &request)?;

    let handle = app.state::<AndroidFiles<tauri::Wry>>().0.clone();
    let result = handle
        .run_mobile_plugin_async::<WriteDocumentResponse>(
            "writeDocumentFromFile",
            WriteDocumentArgs {
                uri,
                path: temp_path.to_string_lossy().into_owned(),
            },
        )
        .await;
    let _ = fs::remove_file(&temp_path);

    let response = result.map_err(|error| format!("ANDROID_WRITE_FAILED:{error}"))?;
    verify_written(response, expected_len)
}

/// 某些系统文档提供方不向应用登记写授权，此时回退到 MediaStore 系统下载目录。
#[tauri::command]
pub async fn android_write_download(app: AppHandle, request: Request<'_>) -> Result<u64, String> {
    let file_name = decode_header(&request, "x-file-name", "ANDROID_WRITE_INVALID_NAME")?;
    let mime_type = decode_header(&request, "x-mime-type", "ANDROID_WRITE_INVALID_MIME")?;
    let (temp_path, expected_len) = stage_request_body(&app, &request)?;

    let handle = app.state::<AndroidFiles<tauri::Wry>>().0.clone();
    let result = handle
        .run_mobile_plugin_async::<WriteDocumentResponse>(
            "writeDownloadFromFile",
            WriteDownloadArgs {
                file_name,
                mime_type,
                path: temp_path.to_string_lossy().into_owned(),
            },
        )
        .await;
    let _ = fs::remove_file(&temp_path);

    let response = result.map_err(|error| format!("ANDROID_DOWNLOAD_WRITE_FAILED:{error}"))?;
    verify_written(response, expected_len)
}

#[tauri::command]
pub async fn android_move_to_background(app: AppHandle) -> Result<(), String> {
    let handle = app.state::<AndroidFiles<tauri::Wry>>().0.clone();
    handle
        .run_mobile_plugin_async::<EmptyResponse>("moveToBackground", EmptyArgs::default())
        .await
        .map(|_| ())
        .map_err(|error| format!("ANDROID_BACKGROUND_FAILED:{error}"))
}

/// 通过 Android 原生 ACTION_VIEW 把外部链接交给系统浏览器。
#[tauri::command]
pub async fn android_open_external(app: AppHandle, url: String) -> Result<(), String> {
    let handle = app.state::<AndroidFiles<tauri::Wry>>().0.clone();
    handle
        .run_mobile_plugin_async::<EmptyResponse>("openExternal", OpenExternalArgs { url })
        .await
        .map(|_| ())
        .map_err(|error| format!("ANDROID_OPEN_EXTERNAL_FAILED:{error}"))
}
