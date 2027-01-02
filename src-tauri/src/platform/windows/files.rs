//! Windows 端导入识别、文件名清理与通用文件工具。

use std::{
    fs::{self, File},
    io::Read,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

use serde::Serialize;
use tauri::ipc::{InvokeBody, Request};

pub(super) const IMPORT_HEADER_BYTES: usize = 4096;
pub(super) const IMAGE_EXTENSIONS: [&str; 6] = ["png", "jpg", "jpeg", "gif", "bmp", "webp"];
pub(super) const ARCHIVE_EXTENSIONS: [&str; 29] = [
    "zip", "zipx", "7z", "rar", "tar", "gz", "tgz", "bz2", "tbz", "tbz2", "xz", "txz", "zst",
    "tzst", "cab", "iso", "wim", "swm", "lzh", "lha", "arj", "cpio", "deb", "rpm", "chm", "udf",
    "vhd", "vhdx", "xar",
];

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum ImportKind {
    Image,
    Archive,
    Other,
}

impl ImportKind {
    pub(super) fn as_str(self) -> &'static str {
        match self {
            Self::Image => "image",
            Self::Archive => "archive",
            Self::Other => "other",
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ImportEntry {
    pub(super) token: String,
    pub(super) image_id: String,
    pub(super) name: String,
    pub(super) size: u64,
    pub(super) mime: String,
    pub(super) kind: String,
    pub(super) header: Vec<u8>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct SaveTarget {
    pub(super) token: String,
    pub(super) name: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Usage {
    pub(super) bytes: u64,
    pub(super) files: u64,
}

pub(super) fn unsupported_entry(name: String) -> ImportEntry {
    ImportEntry {
        token: String::new(),
        image_id: String::new(),
        name,
        size: 0,
        mime: String::new(),
        kind: ImportKind::Other.as_str().to_string(),
        header: Vec::new(),
    }
}

pub(super) fn is_supported_image_name(name: &str) -> bool {
    let extension = Path::new(name)
        .extension()
        .and_then(|extension| extension.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    IMAGE_EXTENSIONS.contains(&extension.as_str())
}

pub(super) fn is_archive_extension(path: &Path) -> bool {
    let extension = path
        .extension()
        .and_then(|extension| extension.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    ARCHIVE_EXTENSIONS.contains(&extension.as_str())
}

pub(super) fn is_archive_mime(mime: &str) -> bool {
    matches!(
        mime,
        "application/zip"
            | "application/x-7z-compressed"
            | "application/vnd.rar"
            | "application/x-tar"
            | "application/gzip"
            | "application/x-bzip2"
            | "application/x-xz"
            | "application/zstd"
            | "application/vnd.ms-cab-compressed"
            | "application/x-iso9660-image"
    )
}

pub(super) fn read_prefix(path: &Path, limit: usize) -> Result<Vec<u8>, String> {
    let mut file = File::open(path).map_err(|error| format!("HEADER_READ_FAILED:{error}"))?;
    let mut buffer = vec![0_u8; limit];
    let mut total = 0;
    while total < limit {
        let read = file
            .read(&mut buffer[total..])
            .map_err(|error| format!("HEADER_READ_FAILED:{error}"))?;
        if read == 0 {
            break;
        }
        total += read;
    }
    buffer.truncate(total);
    Ok(buffer)
}

pub(super) fn detect_mime(path: &Path, header: &[u8]) -> String {
    if header.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        return "image/png".to_string();
    }
    if header.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return "image/jpeg".to_string();
    }
    if header.starts_with(b"GIF87a") || header.starts_with(b"GIF89a") {
        return "image/gif".to_string();
    }
    if header.starts_with(b"BM") {
        return "image/bmp".to_string();
    }
    if header.len() >= 12 && &header[..4] == b"RIFF" && &header[8..12] == b"WEBP" {
        return "image/webp".to_string();
    }
    if header.starts_with(&[0x50, 0x4B, 0x03, 0x04])
        || header.starts_with(&[0x50, 0x4B, 0x05, 0x06])
        || header.starts_with(&[0x50, 0x4B, 0x07, 0x08])
    {
        return "application/zip".to_string();
    }
    if header.starts_with(&[0x37, 0x7A, 0xBC, 0xAF, 0x27, 0x1C]) {
        return "application/x-7z-compressed".to_string();
    }
    if header.starts_with(&[0x52, 0x61, 0x72, 0x21, 0x1A, 0x07]) {
        return "application/vnd.rar".to_string();
    }
    if header.starts_with(&[0x1F, 0x8B]) {
        return "application/gzip".to_string();
    }
    if header.starts_with(b"BZh") {
        return "application/x-bzip2".to_string();
    }
    if header.starts_with(&[0xFD, 0x37, 0x7A, 0x58, 0x5A, 0x00]) {
        return "application/x-xz".to_string();
    }
    if header.starts_with(&[0x28, 0xB5, 0x2F, 0xFD]) {
        return "application/zstd".to_string();
    }
    if header.starts_with(b"MSCF") {
        return "application/vnd.ms-cab-compressed".to_string();
    }
    if header.len() > 265 && &header[257..262] == b"ustar" {
        return "application/x-tar".to_string();
    }

    let extension = path
        .extension()
        .and_then(|extension| extension.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match extension.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" | "jfif" => "image/jpeg",
        "gif" => "image/gif",
        "bmp" => "image/bmp",
        "webp" => "image/webp",
        "zip" | "zipx" => "application/zip",
        "7z" => "application/x-7z-compressed",
        "rar" => "application/vnd.rar",
        "tar" => "application/x-tar",
        "gz" | "tgz" => "application/gzip",
        "bz2" | "tbz" | "tbz2" => "application/x-bzip2",
        "xz" | "txz" => "application/x-xz",
        "zst" | "tzst" => "application/zstd",
        "cab" => "application/vnd.ms-cab-compressed",
        "iso" => "application/x-iso9660-image",
        _ => "application/octet-stream",
    }
    .to_string()
}

pub(super) fn sanitize_file_name(file_name: &str) -> String {
    let base = Path::new(file_name)
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("output");
    let sanitized: String = base
        .chars()
        .map(|ch| {
            if matches!(ch, '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|') {
                '_'
            } else if ch.is_control() {
                '_'
            } else {
                ch
            }
        })
        .collect();
    let trimmed = sanitized.trim().trim_end_matches('.').to_string();
    if trimmed.is_empty() {
        "output".to_string()
    } else {
        trimmed
    }
}

pub(super) fn unique_save_path(folder: &Path, file_name: &str) -> PathBuf {
    let candidate = folder.join(file_name);
    if !candidate.exists() {
        return candidate;
    }
    let path = Path::new(file_name);
    let stem = path
        .file_stem()
        .and_then(|stem| stem.to_str())
        .unwrap_or("output");
    let extension = path
        .extension()
        .and_then(|extension| extension.to_str())
        .map(|extension| format!(".{extension}"))
        .unwrap_or_default();
    for index in 1..10_000 {
        let next = folder.join(format!("{stem} ({index}){extension}"));
        if !next.exists() {
            return next;
        }
    }
    folder.join(format!("{stem}-{}{extension}", now_millis()))
}

pub(super) fn remove_file_if_exists(path: &Path) -> Result<(), String> {
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(format!("TEMP_DELETE_FAILED:{error}")),
    }
}

pub(super) fn now_millis() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
}

pub(super) fn raw_header<'a>(request: &'a Request<'_>, name: &str) -> Result<&'a str, String> {
    request
        .headers()
        .get(name)
        .and_then(|value| value.to_str().ok())
        .ok_or_else(|| format!("MISSING_HEADER:{name}"))
}

pub(super) fn raw_body<'a>(request: &'a Request<'_>) -> Result<&'a [u8], String> {
    match request.body() {
        InvokeBody::Raw(bytes) => Ok(bytes),
        InvokeBody::Json(_) => Err("INVALID_BODY:".to_string()),
    }
}
