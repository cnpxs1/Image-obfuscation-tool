//! Windows 端 `iotweb` 自定义协议与外部 web 目录校验。

use std::{
    fs,
    path::{Component, Path, PathBuf},
};

use percent_encoding::percent_decode_str;
use tauri::http;

pub(super) const WEB_DIR_NAME: &str = "web";
pub(super) const WEB_PROTOCOL: &str = "iotweb";
pub(super) const WEB_ENTRY_URL: &str = "http://iotweb.localhost/index.html";
pub(super) const REQUIRED_WEB_FILES: [&str; 3] =
    ["index.html", "js/app.js", "js/platform/windows/bridge.js"];

pub(super) fn system_prefers_chinese() -> bool {
    #[link(name = "kernel32")]
    extern "system" {
        fn GetUserDefaultUILanguage() -> u16;
    }
    let language = unsafe { GetUserDefaultUILanguage() };
    (language & 0x03ff) == 0x0004
}

pub(super) fn web_root_error(root: &Path, missing: &str) -> String {
    if system_prefers_chinese() {
        format!(
            "未找到有效的 web 网页目录：\n{}\n\n请将 web 文件夹与程序 EXE 放在同一目录，并完整解压便携包后再运行。\n缺少或为空：{}\n外置 Web 模式不使用内嵌回退。",
            root.display(),
            missing
        )
    } else {
        format!(
            "No valid web directory was found:\n{}\n\nPlace the web folder next to the executable and extract the complete portable package before running.\nMissing or empty: {}\nExternal web mode does not use an embedded fallback.",
            root.display(),
            missing
        )
    }
}

pub(super) fn validate_web_root(root: &Path) -> Result<PathBuf, String> {
    let canonical =
        fs::canonicalize(root).map_err(|_| web_root_error(root, REQUIRED_WEB_FILES[0]))?;
    if !canonical.is_dir() {
        return Err(web_root_error(root, REQUIRED_WEB_FILES[0]));
    }
    for required in REQUIRED_WEB_FILES {
        let file = canonical.join(required);
        let valid = fs::metadata(&file)
            .map(|metadata| metadata.is_file() && metadata.len() > 0)
            .unwrap_or(false);
        if !valid {
            return Err(web_root_error(&canonical, required));
        }
    }
    Ok(canonical)
}

pub(super) fn resolve_web_root_for_executable(executable: &Path) -> Result<PathBuf, String> {
    let directory = executable
        .parent()
        .ok_or_else(|| "SESSION_INIT_FAILED:executable directory is unavailable".to_string())?;
    validate_web_root(&directory.join(WEB_DIR_NAME))
}

pub(super) fn web_response(
    status: http::StatusCode,
    content_type: &'static str,
    body: Vec<u8>,
) -> http::Response<Vec<u8>> {
    http::Response::builder()
        .status(status)
        .header(http::header::CONTENT_TYPE, content_type)
        .header(http::header::CACHE_CONTROL, "no-store")
        .header("X-Content-Type-Options", "nosniff")
        .body(body)
        .expect("static web response headers are valid")
}

pub(super) fn resolve_web_file(root: &Path, uri_path: &str) -> Result<PathBuf, http::StatusCode> {
    let decoded = percent_decode_str(uri_path)
        .decode_utf8()
        .map_err(|_| http::StatusCode::BAD_REQUEST)?;
    if decoded.contains('\0') {
        return Err(http::StatusCode::BAD_REQUEST);
    }
    let relative = decoded.trim_start_matches('/');
    let relative = if relative.is_empty() {
        REQUIRED_WEB_FILES[0]
    } else {
        relative
    };
    let relative_path = Path::new(relative);
    if relative_path.is_absolute()
        || relative_path
            .components()
            .any(|component| !matches!(component, Component::Normal(_)))
    {
        return Err(http::StatusCode::FORBIDDEN);
    }

    let canonical =
        fs::canonicalize(root.join(relative_path)).map_err(|_| http::StatusCode::NOT_FOUND)?;
    if !canonical.starts_with(root) {
        return Err(http::StatusCode::FORBIDDEN);
    }
    if !canonical.is_file() {
        return Err(http::StatusCode::NOT_FOUND);
    }
    Ok(canonical)
}

pub(super) fn web_content_type(path: &Path) -> &'static str {
    let extension = path
        .extension()
        .and_then(|extension| extension.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match extension.as_str() {
        "html" | "htm" => "text/html; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "json" => "application/json; charset=utf-8",
        "map" => "application/json; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "ico" => "image/x-icon",
        "bmp" => "image/bmp",
        "txt" | "md" => "text/plain; charset=utf-8",
        "xml" => "application/xml; charset=utf-8",
        "wasm" => "application/wasm",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        _ => "application/octet-stream",
    }
}

pub(super) fn serve_web_request(
    root: &Path,
    request: &http::Request<Vec<u8>>,
) -> http::Response<Vec<u8>> {
    if request.method() != http::Method::GET && request.method() != http::Method::HEAD {
        return web_response(
            http::StatusCode::METHOD_NOT_ALLOWED,
            "text/plain; charset=utf-8",
            b"Method Not Allowed".to_vec(),
        );
    }
    let file = match resolve_web_file(root, request.uri().path()) {
        Ok(file) => file,
        Err(status) => {
            let message = match status {
                http::StatusCode::FORBIDDEN => "Forbidden",
                http::StatusCode::BAD_REQUEST => "Bad Request",
                _ => "Not Found",
            };
            return web_response(
                status,
                "text/plain; charset=utf-8",
                message.as_bytes().to_vec(),
            );
        }
    };
    let bytes = match fs::read(&file) {
        Ok(bytes) => bytes,
        Err(_) => {
            return web_response(
                http::StatusCode::NOT_FOUND,
                "text/plain; charset=utf-8",
                b"Not Found".to_vec(),
            );
        }
    };
    let body = if request.method() == http::Method::HEAD {
        Vec::new()
    } else {
        bytes
    };
    web_response(http::StatusCode::OK, web_content_type(&file), body)
}
