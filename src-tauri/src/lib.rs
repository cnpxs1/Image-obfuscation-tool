#[cfg(target_os = "android")]
mod android_files;
#[cfg(desktop)]
mod media_server;
#[cfg(windows)]
mod sevenzip;

use std::{
    collections::{BTreeMap, HashMap},
    fs::{self, File},
    io::Read,
    path::{Component, Path, PathBuf},
    sync::{Mutex, MutexGuard},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use percent_encoding::percent_decode_str;
use serde::Serialize;
use tauri::{
    http,
    ipc::{InvokeBody, Request, Response},
    AppHandle, Manager, State,
};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

const IMPORT_HEADER_BYTES: usize = 4096;
const STALE_SESSION_AGE: Duration = Duration::from_secs(24 * 60 * 60);
const WEB_DIR_NAME: &str = "web";
const WEB_PROTOCOL: &str = "iotweb";
const WEB_ENTRY_URL: &str = "http://iotweb.localhost/index.html";
const CONFIG_FILE_NAME: &str = "config.json";
const WEBVIEW_DATA_DIR_NAME: &str = ".webview2";
const REQUIRED_WEB_FILES: [&str; 3] = ["index.html", "js/app.js", "js/desktop/bridge.js"];
const IMAGE_EXTENSIONS: [&str; 6] = ["png", "jpg", "jpeg", "gif", "bmp", "webp"];
const ARCHIVE_EXTENSIONS: [&str; 29] = [
    "zip", "zipx", "7z", "rar", "tar", "gz", "tgz", "bz2", "tbz", "tbz2", "xz", "txz", "zst",
    "tzst", "cab", "iso", "wim", "swm", "lzh", "lha", "arj", "cpio", "deb", "rpm", "chm", "udf",
    "vhd", "vhdx", "xar",
];

#[derive(Clone, Copy, PartialEq, Eq)]
enum ImportKind {
    Image,
    Archive,
    Other,
}

impl ImportKind {
    fn as_str(self) -> &'static str {
        match self {
            Self::Image => "image",
            Self::Archive => "archive",
            Self::Other => "other",
        }
    }
}

enum ImageSource {
    /// 用户原始文件，只登记路径，绝不删除或覆盖。
    External(PathBuf),
    /// 从归档解压到 EXE 同级 `.cache` 的文件，随图片一起清理。
    Owned(PathBuf),
}

impl ImageSource {
    fn path(&self) -> &Path {
        match self {
            Self::External(path) | Self::Owned(path) => path,
        }
    }
}

struct ImageRecord {
    name: String,
    source: ImageSource,
    current: Option<PathBuf>,
    thumb: Option<PathBuf>,
}

#[derive(Clone, Copy)]
enum DerivedKind {
    Current,
    Thumb,
}

impl DerivedKind {
    fn parse(value: &str) -> Result<Self, String> {
        match value {
            "current" => Ok(Self::Current),
            "thumb" => Ok(Self::Thumb),
            _ => Err("INVALID_KIND:".to_string()),
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::Current => "current",
            Self::Thumb => "thumb",
        }
    }
}

struct ExportEntry {
    path: PathBuf,
    name: String,
}

struct ExportSession {
    save_token: String,
    directory: PathBuf,
    entries: Vec<ExportEntry>,
    zip_method: Option<u32>,
}

struct PendingExtract {
    path: PathBuf,
    display_name: String,
    size: u64,
    mime: String,
    header: Vec<u8>,
}

#[derive(Default)]
struct SessionInner {
    /// 以图片 ID 为主键的桌面会话记录，图片文件生命周期都在 Rust 侧管理。
    images: HashMap<String, ImageRecord>,
    /// 尚未解压的归档 token → 原归档路径。解压时立即消费。
    pending_archives: HashMap<String, PathBuf>,
    /// 桌面端导出会话：暂存已转码的图片，完成后交给 7z.dll 打包。
    exports: HashMap<String, ExportSession>,
    /// 保存对话框确认过的目标路径。写入前不创建/覆盖文件。
    save_targets: HashMap<String, PathBuf>,
    /// 批量导出时用户选择的目录。
    folders: HashMap<String, PathBuf>,
    counter: u64,
    nonce: u128,
}

impl SessionInner {
    fn next_id(&mut self, prefix: &str) -> String {
        self.counter += 1;
        format!("{prefix}{:x}-{:x}", self.nonce, self.counter)
    }
}

struct SessionState {
    root: PathBuf,
    zip_cache_base: PathBuf,
    zip_cache_root: PathBuf,
    config_path: PathBuf,
    inner: Mutex<SessionInner>,
}

impl SessionState {
    #[cfg(test)]
    fn with_root(root: PathBuf) -> Self {
        let zip_cache_base = root.join(".cache");
        Self::with_roots(root, zip_cache_base)
    }

    fn with_roots(root: PathBuf, zip_cache_base: PathBuf) -> Self {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let zip_cache_root =
            zip_cache_base.join(format!("session-{}-{:x}", std::process::id(), nonce));
        let config_path = zip_cache_base
            .parent()
            .filter(|parent| !parent.as_os_str().is_empty())
            .unwrap_or(&root)
            .join(CONFIG_FILE_NAME);
        Self {
            root,
            zip_cache_base,
            zip_cache_root,
            config_path,
            inner: Mutex::new(SessionInner {
                nonce,
                ..SessionInner::default()
            }),
        }
    }

    fn lock(&self) -> Result<MutexGuard<'_, SessionInner>, String> {
        self.inner.lock().map_err(|_| "SESSION_LOCKED:".to_string())
    }

    fn inspect_paths(&self, paths: &[String]) -> Result<Vec<ImportEntry>, String> {
        let mut inner = self.lock()?;
        let mut entries = Vec::with_capacity(paths.len());

        for raw in paths {
            let requested = PathBuf::from(raw);
            let fallback_name = requested
                .file_name()
                .and_then(|name| name.to_str())
                .unwrap_or(raw.as_str())
                .to_string();

            let canonical = match fs::canonicalize(&requested) {
                Ok(path) => path,
                Err(_) => {
                    entries.push(unsupported_entry(fallback_name));
                    continue;
                }
            };
            let metadata = match fs::metadata(&canonical) {
                Ok(metadata) if metadata.is_file() => metadata,
                _ => {
                    entries.push(unsupported_entry(fallback_name));
                    continue;
                }
            };

            let name = canonical
                .file_name()
                .and_then(|name| name.to_str())
                .unwrap_or(fallback_name.as_str())
                .to_string();
            let header = read_prefix(&canonical, IMPORT_HEADER_BYTES).unwrap_or_default();
            let mime = detect_mime(&canonical, &header);
            let kind = if mime.starts_with("image/") {
                ImportKind::Image
            } else if is_archive_mime(&mime) || is_archive_extension(&canonical) {
                ImportKind::Archive
            } else {
                ImportKind::Other
            };

            let (token, image_id) = match kind {
                ImportKind::Image => {
                    let image_id = inner.next_id("i");
                    inner.images.insert(
                        image_id.clone(),
                        ImageRecord {
                            name: name.clone(),
                            source: ImageSource::External(canonical),
                            current: None,
                            thumb: None,
                        },
                    );
                    (String::new(), image_id)
                }
                ImportKind::Archive => {
                    let token = inner.next_id("a");
                    inner.pending_archives.insert(token.clone(), canonical);
                    (token, String::new())
                }
                ImportKind::Other => (String::new(), String::new()),
            };

            entries.push(ImportEntry {
                token,
                image_id,
                name,
                size: metadata.len(),
                mime,
                kind: kind.as_str().to_string(),
                header,
            });
        }

        Ok(entries)
    }

    /// 使用 7z.dll 流式解压归档中的图片到 EXE 同级的 .cache 会话目录。
    /// 原压缩包不经 IPC 读入 JS 内存；解压出的图片立即登记为 Rust 会话图片。
    #[cfg(windows)]
    fn extract_archive(&self, token: &str) -> Result<Vec<ImportEntry>, String> {
        let archive_path = {
            let mut inner = self.lock()?;
            inner
                .pending_archives
                .remove(token)
                .ok_or_else(|| "ARCHIVE_REFERENCE_MISSING:".to_string())?
        };
        let extraction_id = {
            let mut inner = self.lock()?;
            inner.next_id("archive")
        };
        let destination = self.zip_cache_root.join(extraction_id);
        let extracted = match sevenzip::extract_images(&archive_path, &destination) {
            Ok(extracted) => extracted,
            Err(error) => {
                let _ = fs::remove_dir_all(&destination);
                self.remove_empty_archive_cache_dirs();
                return Err(error);
            }
        };
        if extracted.is_empty() {
            let _ = fs::remove_dir_all(&destination);
            self.remove_empty_archive_cache_dirs();
            return Ok(Vec::new());
        }

        let mut pending = Vec::with_capacity(extracted.len());
        for image in extracted {
            let size = match fs::metadata(&image.path) {
                Ok(metadata) => metadata.len(),
                Err(error) => {
                    let _ = fs::remove_dir_all(&destination);
                    return Err(format!(
                        "ARCHIVE_EXTRACT_FAILED:{}: {error}",
                        image.display_name
                    ));
                }
            };
            let header = read_prefix(&image.path, IMPORT_HEADER_BYTES).unwrap_or_default();
            let mime = detect_mime(&image.path, &header);
            pending.push(PendingExtract {
                path: image.path,
                display_name: image.display_name,
                size,
                mime,
                header,
            });
        }

        let mut inner = self.lock()?;
        let mut entries = Vec::with_capacity(pending.len());
        for item in pending {
            let image_id = inner.next_id("i");
            inner.images.insert(
                image_id.clone(),
                ImageRecord {
                    name: item.display_name.clone(),
                    source: ImageSource::Owned(item.path),
                    current: None,
                    thumb: None,
                },
            );
            entries.push(ImportEntry {
                token: String::new(),
                image_id,
                name: item.display_name,
                size: item.size,
                mime: item.mime,
                kind: ImportKind::Image.as_str().to_string(),
                header: item.header,
            });
        }
        Ok(entries)
    }

    /// 按图片 ID 读取原始文件；普通图片每次重新读取外部路径，归档图片读取 `.cache`。
    fn read_original(&self, image_id: &str) -> Result<Vec<u8>, String> {
        let (path, name) = {
            let inner = self.lock()?;
            let image = inner
                .images
                .get(image_id)
                .ok_or_else(|| "ORIGINAL_MISSING:".to_string())?;
            (image.source.path().to_path_buf(), image.name.clone())
        };
        // 每次访问都重新读取原始路径，确保原文件被替换后不会继续显示旧副本。
        fs::read(&path).map_err(|_| format!("SOURCE_UNAVAILABLE:{name}"))
    }

    /// 原图轻量校验戳：文件大小 + 修改时间。用于确认内存预取内容是否仍是最新版本。
    fn original_stamp(&self, image_id: &str) -> Option<String> {
        let path = {
            let inner = self.lock().ok()?;
            inner.images.get(image_id)?.source.path().to_path_buf()
        };
        let metadata = fs::metadata(path).ok()?;
        let modified = metadata
            .modified()
            .ok()?
            .duration_since(UNIX_EPOCH)
            .ok()?
            .as_nanos();
        Some(format!("{}:{modified}", metadata.len()))
    }

    /// 写入图片的当前版本或缩略图，并替换旧的派生文件。
    fn write_image_derived(
        &self,
        image_id: &str,
        kind: DerivedKind,
        bytes: &[u8],
    ) -> Result<(), String> {
        // 只在分配路径和发布新路径时短暂持锁，磁盘写入不阻塞其他图片的并发读写。
        let path = {
            let mut inner = self.lock()?;
            if !inner.images.contains_key(image_id) {
                return Err(format!("FILE_UNAVAILABLE:{image_id}"));
            }
            self.root
                .join(format!("{}-{}.bin", kind.label(), inner.next_id("d")))
        };
        fs::write(&path, bytes).map_err(|error| format!("TEMP_WRITE_FAILED:{error}"))?;
        let previous = {
            let mut inner = self.lock()?;
            let Some(image) = inner.images.get_mut(image_id) else {
                let _ = fs::remove_file(&path);
                return Err(format!("FILE_UNAVAILABLE:{image_id}"));
            };
            match kind {
                DerivedKind::Current => image.current.replace(path.clone()),
                DerivedKind::Thumb => image.thumb.replace(path.clone()),
            }
        };
        if let Some(previous) = previous {
            if previous != path {
                let _ = fs::remove_file(previous);
            }
        }
        Ok(())
    }

    /// 读取图片的当前版本或缩略图；不存在或图片已经删除时返回 None。
    fn read_image_derived(
        &self,
        image_id: &str,
        kind: DerivedKind,
    ) -> Result<Option<Vec<u8>>, String> {
        let path = {
            let inner = self.lock()?;
            let Some(image) = inner.images.get(image_id) else {
                return Ok(None);
            };
            match kind {
                DerivedKind::Current => image.current.clone(),
                DerivedKind::Thumb => image.thumb.clone(),
            }
        };
        let Some(path) = path else {
            return Ok(None);
        };
        match fs::read(&path) {
            Ok(bytes) => Ok(Some(bytes)),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(format!("TEMP_READ_FAILED:{error}")),
        }
    }

    /// 删除单个派生缓存。图片已经被删除时按幂等处理，允许清理在途缩略图任务。
    fn delete_image_derived(&self, image_id: &str, kind: DerivedKind) -> Result<(), String> {
        let path = {
            let mut inner = self.lock()?;
            let Some(image) = inner.images.get_mut(image_id) else {
                return Ok(());
            };
            match kind {
                DerivedKind::Current => image.current.take(),
                DerivedKind::Thumb => image.thumb.take(),
            }
        };
        if let Some(path) = path {
            remove_file_if_exists(&path)?;
        }
        Ok(())
    }

    /// 一次删除图片及其全部派生文件；仅删除应用拥有的归档解压文件，绝不删除用户原图。
    fn delete_image(&self, image_id: &str) -> Result<(), String> {
        let (current, thumb, owned) = {
            let mut inner = self.lock()?;
            let Some(image) = inner.images.remove(image_id) else {
                return Ok(());
            };
            let owned = match image.source {
                ImageSource::External(_) => None,
                ImageSource::Owned(path) => Some(path),
            };
            (image.current, image.thumb, owned)
        };
        let mut errors = Vec::new();
        for path in [current, thumb, owned].into_iter().flatten() {
            if let Err(error) = remove_file_if_exists(&path) {
                errors.push(error);
            }
        }
        self.remove_empty_archive_cache_dirs();
        if errors.is_empty() {
            Ok(())
        } else {
            Err(errors.join("; "))
        }
    }

    fn clear_session(&self) -> Result<(), String> {
        let mut inner = self.lock()?;
        let export_save_tokens: Vec<String> = inner
            .exports
            .drain()
            .map(|(_, export)| export.save_token)
            .collect();
        for token in export_save_tokens {
            inner.save_targets.remove(&token);
        }
        inner.images.clear();
        inner.pending_archives.clear();
        let _ = fs::remove_dir_all(&self.root);
        fs::create_dir_all(&self.root).map_err(|error| format!("TEMP_WRITE_FAILED:{error}"))?;
        let _ = fs::remove_dir_all(&self.zip_cache_root);
        self.remove_empty_archive_cache_dirs();
        Ok(())
    }

    fn remove_empty_archive_cache_dirs(&self) {
        let _ = fs::remove_dir(&self.zip_cache_root);
        let _ = fs::remove_dir(&self.zip_cache_base);
    }

    fn session_usage(&self) -> Result<Usage, String> {
        let mut usage = directory_usage(&self.root)?;
        let archive_usage = directory_usage(&self.zip_cache_root)?;
        usage.bytes = usage.bytes.saturating_add(archive_usage.bytes);
        usage.files = usage.files.saturating_add(archive_usage.files);
        Ok(usage)
    }

    /// 读取 EXE 同级的 JSON 配置。文件不存在或格式无效时使用空配置。
    fn read_config(&self) -> BTreeMap<String, String> {
        let Ok(bytes) = fs::read(&self.config_path) else {
            return BTreeMap::new();
        };
        serde_json::from_slice(&bytes).unwrap_or_else(|error| {
            eprintln!("Failed to read config, using defaults: {error}");
            BTreeMap::new()
        })
    }

    /// 以格式化 JSON 原子替换 EXE 同级的配置文件。
    fn save_config(&self, config: BTreeMap<String, String>) -> Result<(), String> {
        let json = serde_json::to_string_pretty(&config)
            .map_err(|error| format!("CONFIG_WRITE_FAILED:{error}"))?;
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let temporary = self.config_path.with_file_name(format!(
            ".{CONFIG_FILE_NAME}.{}-{nonce}.tmp",
            std::process::id(),
        ));
        fs::write(&temporary, format!("{json}\n"))
            .map_err(|error| format!("CONFIG_WRITE_FAILED:{error}"))?;
        if let Err(error) = replace_file_atomically(&temporary, &self.config_path) {
            let _ = fs::remove_file(&temporary);
            return Err(format!("CONFIG_WRITE_FAILED:{error}"));
        }
        Ok(())
    }

    fn create_save_target(&self, path: PathBuf) -> Result<SaveTarget, String> {
        let parent = path
            .parent()
            .ok_or_else(|| "INVALID_SAVE_PATH:".to_string())?;
        if !parent.is_dir() {
            return Err("INVALID_SAVE_PATH:".to_string());
        }
        let name = path
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("output")
            .to_string();
        let mut inner = self.lock()?;
        let token = inner.next_id("s");
        inner.save_targets.insert(token.clone(), path);
        Ok(SaveTarget { token, name })
    }

    fn write_save_target(&self, token: &str, bytes: &[u8]) -> Result<(), String> {
        let path = {
            let mut inner = self.lock()?;
            inner
                .save_targets
                .remove(token)
                .ok_or_else(|| "SAVE_TARGET_MISSING:".to_string())?
        };
        fs::write(&path, bytes).map_err(|error| format!("SAVE_FAILED:{error}"))
    }

    fn cancel_save_target(&self, token: &str) -> Result<(), String> {
        let mut inner = self.lock()?;
        inner.save_targets.remove(token);
        Ok(())
    }

    fn create_folder_target(&self, path: PathBuf) -> Result<String, String> {
        if !path.is_dir() {
            return Err("INVALID_FOLDER:".to_string());
        }
        let mut inner = self.lock()?;
        let token = inner.next_id("d");
        inner.folders.insert(token.clone(), path);
        Ok(token)
    }

    fn prepare_save_in_folder(
        &self,
        folder_token: &str,
        file_name: &str,
    ) -> Result<SaveTarget, String> {
        let folder = {
            let inner = self.lock()?;
            inner
                .folders
                .get(folder_token)
                .cloned()
                .ok_or_else(|| "FOLDER_MISSING:".to_string())?
        };
        if !folder.is_dir() {
            return Err("FOLDER_MISSING:".to_string());
        }
        let path = unique_save_path(&folder, &sanitize_file_name(file_name));
        self.create_save_target(path)
    }

    fn release_folder(&self, token: &str) -> Result<(), String> {
        let mut inner = self.lock()?;
        inner.folders.remove(token);
        Ok(())
    }

    /// 开始一次 Rust 侧导出：暂存目录由会话拥有，完成或取消后整体删除。
    fn begin_export(&self, save_token: &str, zip_method: Option<u32>) -> Result<String, String> {
        if let Some(method) = zip_method {
            if method != 0 && method != 8 {
                return Err("EXPORT_PACK_FAILED:unsupported zip compression method".to_string());
            }
        }
        let mut inner = self.lock()?;
        if !inner.save_targets.contains_key(save_token) {
            return Err("SAVE_TARGET_MISSING:".to_string());
        }
        let export_token = inner.next_id("e");
        let directory = self.root.join(format!("export-{export_token}"));
        fs::create_dir_all(&directory)
            .map_err(|error| format!("EXPORT_STAGE_FAILED:create staging directory: {error}"))?;
        inner.exports.insert(
            export_token.clone(),
            ExportSession {
                save_token: save_token.to_string(),
                directory,
                entries: Vec::new(),
                zip_method,
            },
        );
        Ok(export_token)
    }

    /// 追加一张已经转码完成的图片到导出暂存目录。
    fn stage_export(
        &self,
        export_token: &str,
        image_id: &str,
        archive_name: &str,
        bytes: &[u8],
    ) -> Result<(), String> {
        let mut inner = self.lock()?;
        if !inner.images.contains_key(image_id) {
            return Err(format!("FILE_UNAVAILABLE:{image_id}"));
        }
        let export = inner
            .exports
            .get_mut(export_token)
            .ok_or_else(|| "EXPORT_STAGE_FAILED:export session unavailable".to_string())?;
        let safe_name = sanitize_file_name(archive_name);
        let index = export.entries.len() + 1;
        let path = export.directory.join(format!("{index:05}-{safe_name}"));
        fs::write(&path, bytes)
            .map_err(|error| format!("EXPORT_STAGE_FAILED:write staging file: {error}"))?;
        export.entries.push(ExportEntry {
            path,
            name: safe_name,
        });
        Ok(())
    }

    fn cancel_export(&self, export_token: &str) -> Result<(), String> {
        let export = {
            let mut inner = self.lock()?;
            let export = inner.exports.remove(export_token);
            if let Some(session) = export.as_ref() {
                inner.save_targets.remove(&session.save_token);
            }
            export
        };
        if let Some(export) = export {
            let _ = fs::remove_dir_all(&export.directory);
        }
        Ok(())
    }

    /// 用 7z.dll 将暂存文件打包到用户确认的目标路径，成功后原子替换目标文件。
    #[cfg(windows)]
    fn finish_export(&self, export_token: &str) -> Result<(), String> {
        let (export, target) = {
            let mut inner = self.lock()?;
            let export = inner
                .exports
                .remove(export_token)
                .ok_or_else(|| "EXPORT_PACK_FAILED:export session unavailable".to_string())?;
            let target = inner.save_targets.remove(&export.save_token);
            (export, target)
        };
        let result = (|| -> Result<(), String> {
            let target = target.ok_or_else(|| "SAVE_TARGET_MISSING:".to_string())?;
            let parent = target
                .parent()
                .ok_or_else(|| "INVALID_SAVE_PATH:".to_string())?;
            if !parent.is_dir() {
                return Err("INVALID_SAVE_PATH:".to_string());
            }
            let temporary = temporary_sibling_path(&target)?;
            let entries: Vec<sevenzip::PackEntry> = export
                .entries
                .iter()
                .map(|entry| sevenzip::PackEntry {
                    path: entry.path.clone(),
                    name: entry.name.clone(),
                })
                .collect();
            let pack_result = sevenzip::pack_zip(&entries, &temporary, export.zip_method);
            if let Err(error) = pack_result {
                let _ = fs::remove_file(&temporary);
                return Err(error);
            }
            if let Err(error) = replace_file_atomically(&temporary, &target) {
                let _ = fs::remove_file(&temporary);
                return Err(error);
            }
            Ok(())
        })();
        let _ = fs::remove_dir_all(&export.directory);
        result
    }

    fn cleanup(&self) {
        let _ = fs::remove_dir_all(&self.root);
        let _ = fs::remove_dir_all(&self.zip_cache_root);
        let _ = fs::remove_dir(&self.zip_cache_base);
    }
}

fn directory_usage(root: &Path) -> Result<Usage, String> {
    let mut usage = Usage { bytes: 0, files: 0 };
    if !root.exists() {
        return Ok(usage);
    }
    let mut pending = vec![root.to_path_buf()];
    while let Some(directory) = pending.pop() {
        let entries =
            fs::read_dir(&directory).map_err(|error| format!("TEMP_READ_FAILED:{error}"))?;
        for entry in entries {
            let entry = entry.map_err(|error| format!("TEMP_READ_FAILED:{error}"))?;
            let metadata = entry
                .metadata()
                .map_err(|error| format!("TEMP_READ_FAILED:{error}"))?;
            if metadata.is_dir() {
                pending.push(entry.path());
            } else if metadata.is_file() {
                usage.bytes = usage.bytes.saturating_add(metadata.len());
                usage.files += 1;
            }
        }
    }
    Ok(usage)
}

fn temporary_sibling_path(target: &Path) -> Result<PathBuf, String> {
    let parent = target
        .parent()
        .ok_or_else(|| "INVALID_SAVE_PATH:".to_string())?;
    let name = target
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| "export".to_string());
    for attempt in 0..1000 {
        let candidate = parent.join(format!(
            ".{name}.{}-{}-{attempt}.tmp",
            std::process::id(),
            now_millis()
        ));
        if !candidate.exists() {
            return Ok(candidate);
        }
    }
    Err("EXPORT_PACK_FAILED:unable to allocate temporary export file name".to_string())
}

#[cfg(windows)]
fn replace_file_atomically(source: &Path, target: &Path) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "kernel32")]
    extern "system" {
        fn MoveFileExW(
            existing_file_name: *const u16,
            new_file_name: *const u16,
            flags: u32,
        ) -> i32;
    }
    let source_wide: Vec<u16> = source.as_os_str().encode_wide().chain(Some(0)).collect();
    let target_wide: Vec<u16> = target.as_os_str().encode_wide().chain(Some(0)).collect();
    let flags = 0x1 | 0x8; // MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH
    let ok = unsafe { MoveFileExW(source_wide.as_ptr(), target_wide.as_ptr(), flags) };
    if ok != 0 {
        Ok(())
    } else {
        Err(format!(
            "EXPORT_REPLACE_FAILED:{}",
            std::io::Error::last_os_error()
        ))
    }
}

#[cfg(not(windows))]
fn replace_file_atomically(source: &Path, target: &Path) -> Result<(), String> {
    if target.exists() {
        fs::remove_file(target).map_err(|error| format!("EXPORT_REPLACE_FAILED:{error}"))?;
    }
    fs::rename(source, target).map_err(|error| format!("EXPORT_REPLACE_FAILED:{error}"))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ImportEntry {
    token: String,
    image_id: String,
    name: String,
    size: u64,
    mime: String,
    kind: String,
    header: Vec<u8>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SaveTarget {
    token: String,
    name: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Usage {
    bytes: u64,
    files: u64,
}

fn unsupported_entry(name: String) -> ImportEntry {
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

fn is_supported_image_name(name: &str) -> bool {
    let extension = Path::new(name)
        .extension()
        .and_then(|extension| extension.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    IMAGE_EXTENSIONS.contains(&extension.as_str())
}

fn is_archive_extension(path: &Path) -> bool {
    let extension = path
        .extension()
        .and_then(|extension| extension.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    ARCHIVE_EXTENSIONS.contains(&extension.as_str())
}

fn is_archive_mime(mime: &str) -> bool {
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

fn read_prefix(path: &Path, limit: usize) -> Result<Vec<u8>, String> {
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

fn detect_mime(path: &Path, header: &[u8]) -> String {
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

fn sanitize_file_name(file_name: &str) -> String {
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

fn unique_save_path(folder: &Path, file_name: &str) -> PathBuf {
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

fn remove_file_if_exists(path: &Path) -> Result<(), String> {
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(format!("TEMP_DELETE_FAILED:{error}")),
    }
}

fn now_millis() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
}

fn cleanup_stale_sessions(base: &Path) {
    let Ok(entries) = fs::read_dir(base) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str() else {
            continue;
        };
        if !name.starts_with("session-") || !entry.path().is_dir() {
            continue;
        }
        let Ok(metadata) = entry.metadata() else {
            continue;
        };
        let Ok(modified) = metadata.modified() else {
            continue;
        };
        if SystemTime::now()
            .duration_since(modified)
            .unwrap_or_default()
            >= STALE_SESSION_AGE
        {
            let _ = fs::remove_dir_all(entry.path());
        }
    }
}

fn create_session() -> Result<SessionState, String> {
    let executable = std::env::current_exe()
        .map_err(|error| format!("SESSION_INIT_FAILED:current executable: {error}"))?;
    let executable_dir = executable
        .parent()
        .ok_or_else(|| "SESSION_INIT_FAILED:executable directory is unavailable".to_string())?;
    let cache_base = executable_dir.join(".cache");
    fs::create_dir_all(&cache_base)
        .map_err(|error| format!("SESSION_INIT_FAILED:create session directory: {error}"))?;
    cleanup_stale_sessions(&cache_base);
    let root = cache_base.join(format!("session-{}-{}", std::process::id(), now_millis()));
    fs::create_dir_all(&root)
        .map_err(|error| format!("SESSION_INIT_FAILED:create session directory: {error}"))?;
    Ok(SessionState::with_roots(root, cache_base))
}

fn raw_header<'a>(request: &'a Request<'_>, name: &str) -> Result<&'a str, String> {
    request
        .headers()
        .get(name)
        .and_then(|value| value.to_str().ok())
        .ok_or_else(|| format!("MISSING_HEADER:{name}"))
}

fn raw_body<'a>(request: &'a Request<'_>) -> Result<&'a [u8], String> {
    match request.body() {
        InvokeBody::Raw(bytes) => Ok(bytes),
        InvokeBody::Json(_) => Err("INVALID_BODY:".to_string()),
    }
}

#[cfg(windows)]
fn system_prefers_chinese() -> bool {
    #[link(name = "kernel32")]
    extern "system" {
        fn GetUserDefaultUILanguage() -> u16;
    }
    let language = unsafe { GetUserDefaultUILanguage() };
    (language & 0x03ff) == 0x0004
}

#[cfg(not(windows))]
fn system_prefers_chinese() -> bool {
    ["LC_ALL", "LC_MESSAGES", "LANG"].iter().any(|key| {
        std::env::var(key)
            .map(|value| value.to_ascii_lowercase().starts_with("zh"))
            .unwrap_or(false)
    })
}

fn web_root_error(root: &Path, missing: &str) -> String {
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

fn validate_web_root(root: &Path) -> Result<PathBuf, String> {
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

fn resolve_web_root_for_executable(executable: &Path) -> Result<PathBuf, String> {
    let directory = executable
        .parent()
        .ok_or_else(|| "SESSION_INIT_FAILED:executable directory is unavailable".to_string())?;
    validate_web_root(&directory.join(WEB_DIR_NAME))
}

fn web_response(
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

fn resolve_web_file(root: &Path, uri_path: &str) -> Result<PathBuf, http::StatusCode> {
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

fn web_content_type(path: &Path) -> &'static str {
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

fn serve_web_request(root: &Path, request: &http::Request<Vec<u8>>) -> http::Response<Vec<u8>> {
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

#[tauri::command]
fn desktop_inspect_paths(
    paths: Vec<String>,
    session: State<'_, SessionState>,
) -> Result<Vec<ImportEntry>, String> {
    session.inspect_paths(&paths)
}

#[cfg(windows)]
#[tauri::command]
async fn desktop_extract_archive(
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
fn desktop_read_image_original(
    image_id: String,
    session: State<'_, SessionState>,
) -> Result<Response, String> {
    Ok(Response::new(session.read_original(&image_id)?))
}

#[tauri::command(async)]
fn desktop_original_stamps(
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
fn desktop_write_image_derived(
    request: Request<'_>,
    session: State<'_, SessionState>,
) -> Result<(), String> {
    let image_id = raw_header(&request, "x-image-id")?;
    let kind = DerivedKind::parse(raw_header(&request, "x-derived-kind")?)?;
    session.write_image_derived(image_id, kind, raw_body(&request)?)
}

#[tauri::command(async)]
fn desktop_read_image_derived(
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
fn desktop_delete_image_derived(
    image_id: String,
    kind: String,
    session: State<'_, SessionState>,
) -> Result<(), String> {
    session.delete_image_derived(&image_id, DerivedKind::parse(&kind)?)
}

#[tauri::command(async)]
fn desktop_delete_image(image_id: String, session: State<'_, SessionState>) -> Result<(), String> {
    session.delete_image(&image_id)
}

#[tauri::command(async)]
fn desktop_clear_session(session: State<'_, SessionState>) -> Result<(), String> {
    session.clear_session()
}

#[tauri::command(async)]
fn desktop_session_usage(session: State<'_, SessionState>) -> Result<Usage, String> {
    session.session_usage()
}

#[tauri::command]
fn desktop_save_config(
    config: BTreeMap<String, String>,
    session: State<'_, SessionState>,
) -> Result<(), String> {
    session.save_config(config)
}

#[tauri::command]
async fn desktop_confirm(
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
    #[cfg(desktop)]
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

fn validate_external_url(url: &str) -> Result<tauri::Url, String> {
    let parsed =
        tauri::Url::parse(url).map_err(|error| format!("OPEN_EXTERNAL_INVALID_URL:{error}"))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("OPEN_EXTERNAL_UNSUPPORTED:".to_string());
    }
    Ok(parsed)
}

fn parse_color_ref(value: &str) -> Result<u32, String> {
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

#[cfg(windows)]
fn open_system_browser(url: &str) -> Result<(), String> {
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

#[cfg(not(windows))]
fn open_system_browser(url: &str) -> Result<(), String> {
    let program = if cfg!(target_os = "macos") {
        "open"
    } else {
        "xdg-open"
    };
    std::process::Command::new(program)
        .arg(url)
        .spawn()
        .map(|_| ())
        .map_err(|error| format!("OPEN_EXTERNAL_FAILED:{error}"))
}

#[tauri::command]
fn desktop_open_external(url: String) -> Result<(), String> {
    let parsed = validate_external_url(&url)?;
    open_system_browser(parsed.as_str())
}

#[cfg(windows)]
fn apply_windows_title_bar_colors(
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
fn desktop_set_window_theme(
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
    #[cfg(windows)]
    apply_windows_title_bar_colors(&window, background, foreground, border)?;
    #[cfg(not(windows))]
    let _ = (background, foreground, border);
    Ok(())
}

#[tauri::command]
fn desktop_set_window_title(app: AppHandle, title: String) -> Result<(), String> {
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
fn desktop_export_begin(
    save_token: String,
    compression_method: Option<u32>,
    session: State<'_, SessionState>,
) -> Result<String, String> {
    session.begin_export(&save_token, compression_method)
}

#[tauri::command]
fn desktop_export_stage(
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

#[cfg(windows)]
#[tauri::command]
async fn desktop_export_finish(export_token: String, app: AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let session = app.state::<SessionState>();
        session.finish_export(&export_token)
    })
    .await
    .map_err(|error| format!("EXPORT_PACK_FAILED:{error}"))?
}

#[tauri::command]
fn desktop_export_cancel(
    export_token: String,
    session: State<'_, SessionState>,
) -> Result<(), String> {
    session.cancel_export(&export_token)
}

#[tauri::command]
fn desktop_write_save_target(
    request: Request<'_>,
    session: State<'_, SessionState>,
) -> Result<(), String> {
    let token = raw_header(&request, "x-save-token")?;
    session.write_save_target(token, raw_body(&request)?)
}

#[tauri::command]
fn desktop_cancel_save_target(
    token: String,
    session: State<'_, SessionState>,
) -> Result<(), String> {
    session.cancel_save_target(&token)
}

#[tauri::command]
fn desktop_prepare_save_in_folder(
    folder_token: String,
    file_name: String,
    session: State<'_, SessionState>,
) -> Result<SaveTarget, String> {
    session.prepare_save_in_folder(&folder_token, &file_name)
}

#[tauri::command]
fn desktop_release_folder(
    folder_token: String,
    session: State<'_, SessionState>,
) -> Result<(), String> {
    session.release_folder(&folder_token)
}

#[tauri::command]
async fn desktop_pick_import_files(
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
async fn desktop_pick_save_file(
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

#[cfg(desktop)]
#[tauri::command]
async fn desktop_pick_save_folder(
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

#[cfg(windows)]
fn webview_browser_args() -> String {
    let mut args = String::from("--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection");
    if let Ok(extra) = std::env::var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS") {
        let extra = extra.trim();
        if !extra.is_empty() {
            args.push(' ');
            args.push_str(extra);
        }
    }
    args
}

#[cfg(desktop)]
fn create_main_window(
    app: &mut tauri::App,
    initial_config: &BTreeMap<String, String>,
    media_base: &str,
) -> Result<(), Box<dyn std::error::Error>> {
    let url =
        if tauri::is_dev() {
            let dev_url =
                app.config().build.dev_url.clone().ok_or_else(|| {
                    std::io::Error::other("development mode requires build.devUrl")
                })?;
            tauri::WebviewUrl::External(dev_url)
        } else {
            tauri::WebviewUrl::CustomProtocol(
                tauri::Url::parse(WEB_ENTRY_URL).map_err(std::io::Error::other)?,
            )
        };

    let executable = std::env::current_exe()?;
    let executable_dir = executable
        .parent()
        .ok_or_else(|| std::io::Error::other("executable directory is unavailable"))?;
    let webview_data_dir = executable_dir.join(WEBVIEW_DATA_DIR_NAME);
    fs::create_dir_all(&webview_data_dir)?;
    let config_script = format!(
        "window.__DESKTOP_MEDIA_BASE__ = {};\nwindow.__DESKTOP_INITIAL_CONFIG__ = {};\n{}",
        serde_json::to_string(media_base)?,
        serde_json::to_string(initial_config)?,
        include_str!("config_shim.js")
    );
    let initial_theme = match initial_config.get("ui-theme").map(String::as_str) {
        Some("dark") => Some(tauri::Theme::Dark),
        Some("light") => Some(tauri::Theme::Light),
        _ => None,
    };

    let mut builder = tauri::WebviewWindowBuilder::new(&*app, "main", url)
        .title("图片混淆工具")
        .inner_size(1360.0, 860.0)
        .min_inner_size(1024.0, 620.0)
        .center()
        .resizable(true)
        .fullscreen(false)
        .theme(initial_theme)
        .data_directory(webview_data_dir)
        .initialization_script(config_script);
    #[cfg(windows)]
    {
        let browser_args = webview_browser_args();
        builder = builder
            .additional_browser_args(&browser_args)
            .drag_and_drop(true);
    }
    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon)?;
    }
    builder.build()?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(desktop)]
    run_desktop();
    #[cfg(mobile)]
    run_mobile();
}

#[cfg(desktop)]
fn run_desktop() {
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
                    http::StatusCode::NOT_FOUND,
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
            desktop_inspect_paths,
            desktop_extract_archive,
            desktop_read_image_original,
            desktop_original_stamps,
            desktop_write_image_derived,
            desktop_read_image_derived,
            desktop_delete_image_derived,
            desktop_delete_image,
            desktop_clear_session,
            desktop_session_usage,
            desktop_save_config,
            desktop_confirm,
            desktop_open_external,
            desktop_set_window_theme,
            desktop_set_window_title,
            desktop_export_begin,
            desktop_export_stage,
            desktop_export_finish,
            desktop_export_cancel,
            desktop_write_save_target,
            desktop_cancel_save_target,
            desktop_prepare_save_in_folder,
            desktop_release_folder,
            desktop_pick_import_files,
            desktop_pick_save_file,
            desktop_pick_save_folder,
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

#[cfg(mobile)]
fn run_mobile() {
    #[cfg(target_os = "android")]
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(android_files::init())
        .append_invoke_initialization_script("window.__APP_PLATFORM__ = 'android';")
        .invoke_handler(tauri::generate_handler![
            android_files::android_pick_documents,
            android_files::android_save_document,
            android_files::android_write_document,
            android_files::android_write_download,
            android_files::android_move_to_background,
            android_files::android_open_external,
        ]);
    #[cfg(not(target_os = "android"))]
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .append_invoke_initialization_script("window.__APP_PLATFORM__ = 'ios';");

    builder
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn temp_dir(label: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!(
            "image-obfuscation-tool-test-{label}-{}-{}",
            std::process::id(),
            now_millis()
        ));
        fs::create_dir_all(&path).expect("create test directory");
        path
    }

    #[test]
    fn external_links_allow_only_http_and_https() {
        assert_eq!(
            validate_external_url("https://github.com/cnpxs1/Image-obfuscation-tool")
                .expect("https link")
                .scheme(),
            "https"
        );
        assert_eq!(
            validate_external_url("http://example.com/license")
                .expect("http link")
                .scheme(),
            "http"
        );
        for invalid in [
            "javascript:alert(1)",
            "file:///C:/Windows/win.ini",
            "not a url",
        ] {
            let error = validate_external_url(invalid).expect_err(invalid);
            assert!(
                error == "OPEN_EXTERNAL_UNSUPPORTED:"
                    || error.starts_with("OPEN_EXTERNAL_INVALID_URL:"),
                "{invalid}: {error}"
            );
            assert!(
                !error
                    .chars()
                    .any(|character| ('\u{4e00}'..='\u{9fff}').contains(&character)),
                "external URL errors must not embed localized text: {error}"
            );
        }
    }

    #[test]
    fn titlebar_colors_parse_as_colorref() {
        assert_eq!(parse_color_ref("#FF8000").expect("parse color"), 0x0080ff);
        assert_eq!(parse_color_ref("#151a21").expect("parse color"), 0x211a15);
        assert!(parse_color_ref("#fff").is_err());
        assert!(parse_color_ref("white").is_err());
    }

    fn owned_image_path(session: &SessionState, image_id: &str) -> PathBuf {
        let inner = session.lock().expect("lock session");
        match &inner.images.get(image_id).expect("image record").source {
            ImageSource::Owned(path) => path.clone(),
            ImageSource::External(_) => panic!("expected owned archive image"),
        }
    }

    #[test]
    fn original_reference_reads_latest_file_without_copying() {
        let root = temp_dir("original");
        let source = root.join("source.png");
        fs::write(&source, b"\x89PNG\r\n\x1a\nfirst").expect("write source");
        let session = SessionState::with_root(root.join("session"));
        fs::create_dir_all(&session.root).expect("create session directory");

        let entries = session
            .inspect_paths(&[source.to_string_lossy().into_owned()])
            .expect("inspect source");
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].kind, "image");
        assert_eq!(entries[0].mime, "image/png");
        let image_id = entries[0].image_id.clone();
        assert!(entries[0].token.is_empty());
        let first_stamp = session
            .original_stamp(&image_id)
            .expect("first original stamp");

        // 原图没有被复制进会话目录，修改原文件后读取到的是新内容。
        fs::write(&source, b"\x89PNG\r\n\x1a\nsecond").expect("replace source");
        let second_stamp = session
            .original_stamp(&image_id)
            .expect("updated original stamp");
        assert_ne!(first_stamp, second_stamp);
        assert_eq!(
            session.read_original(&image_id).expect("read original"),
            b"\x89PNG\r\n\x1a\nsecond"
        );
        assert!(!session.root.join("source.png.bin").exists());

        fs::remove_file(&source).expect("remove source");
        assert!(session
            .read_original(&image_id)
            .expect_err("missing source should fail")
            .starts_with("SOURCE_UNAVAILABLE:"));
        assert!(session.original_stamp(&image_id).is_none());
        session.cleanup();
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn image_derived_files_and_delete_lifecycle_are_owned_by_rust() {
        let root = temp_dir("derived");
        let session = SessionState::with_root(root.join("session"));
        fs::create_dir_all(&session.root).expect("create session directory");
        let source = root.join("source.png");
        fs::write(&source, b"\x89PNG\r\n\x1a\noriginal").expect("write source");
        let entries = session
            .inspect_paths(&[source.to_string_lossy().into_owned()])
            .expect("inspect source");
        let image_id = entries[0].image_id.clone();
        session
            .write_image_derived(&image_id, DerivedKind::Current, b"png-bytes")
            .expect("write current");
        session
            .write_image_derived(&image_id, DerivedKind::Thumb, b"thumb")
            .expect("write thumb");
        assert_eq!(
            session
                .read_image_derived(&image_id, DerivedKind::Current)
                .expect("read current")
                .expect("current exists"),
            b"png-bytes"
        );
        let usage = session.session_usage().expect("usage");
        assert_eq!(usage.bytes, 14);
        assert_eq!(usage.files, 2);

        // 单独删除 current_ 只移除当前版本，后续读取仍可回退原图。
        session
            .delete_image_derived(&image_id, DerivedKind::Current)
            .expect("delete current");
        assert!(session
            .read_image_derived(&image_id, DerivedKind::Current)
            .expect("read deleted current")
            .is_none());
        assert_eq!(
            session.read_original(&image_id).expect("read source"),
            b"\x89PNG\r\n\x1a\noriginal"
        );

        // 删除图片会清掉图片记录与全部派生文件，但绝不会删除用户原文件。
        session.delete_image(&image_id).expect("delete image");
        assert!(source.exists());
        assert!(session
            .read_original(&image_id)
            .expect_err("deleted image record must fail")
            .starts_with("ORIGINAL_MISSING:"));
        assert_eq!(
            session.session_usage().expect("usage after delete").files,
            0
        );

        // 重新登记并写入派生文件后，清空会话应删除所有缓存文件。
        let entries = session
            .inspect_paths(&[source.to_string_lossy().into_owned()])
            .expect("inspect source again");
        session
            .write_image_derived(&entries[0].image_id, DerivedKind::Current, b"cache")
            .expect("write current again");
        session.clear_session().expect("clear session");
        assert!(session
            .read_image_derived(&entries[0].image_id, DerivedKind::Current)
            .expect("read missing current")
            .is_none());
        assert_eq!(session.session_usage().expect("usage after clear").files, 0);
        assert!(source.exists());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn file_names_cannot_escape_export_folder() {
        assert_eq!(sanitize_file_name("../../evil?.png"), "evil_.png");
        assert_eq!(sanitize_file_name("..\\..\\evil?.png"), "evil_.png");
        assert_eq!(sanitize_file_name("   ..."), "output");
    }

    #[test]
    fn export_does_not_overwrite_batch_files() {
        let root = temp_dir("export");
        fs::write(root.join("demo.png"), b"existing").expect("write existing");
        assert_eq!(
            unique_save_path(&root, "demo.png"),
            root.join("demo (1).png")
        );
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn config_json_round_trips_beside_local_cache_directory() {
        let root = temp_dir("config");
        let session_root = root.join("session");
        let cache_base = root.join("portable").join(".cache");
        fs::create_dir_all(&session_root).expect("create session directory");
        fs::create_dir_all(&cache_base).expect("create cache directory");
        let session = SessionState::with_roots(session_root, cache_base);
        assert_eq!(
            session.config_path,
            root.join("portable").join(CONFIG_FILE_NAME)
        );

        let mut config = BTreeMap::new();
        config.insert("ui-theme".to_string(), "dark".to_string());
        config.insert(
            "i18n.custom".to_string(),
            "[{\"id\":\"demo\",\"name\":\"演示\"}]".to_string(),
        );
        session
            .save_config(config.clone())
            .expect("save config JSON");
        assert_eq!(session.read_config(), config);
        let text = fs::read_to_string(&session.config_path).expect("read config JSON");
        assert!(text.contains("\"ui-theme\": \"dark\""));
        assert!(text.ends_with('\n'));

        let mut updated = config;
        updated.insert("imageQuality".to_string(), "88".to_string());
        session
            .save_config(updated.clone())
            .expect("replace config JSON");
        assert_eq!(session.read_config(), updated);

        fs::write(&session.config_path, b"{invalid").expect("write invalid config");
        assert!(session.read_config().is_empty());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn batch_export_writes_only_selected_folder_targets() {
        let root = temp_dir("batch-export");
        let output = root.join("output");
        fs::create_dir_all(&output).expect("create output folder");
        let session = SessionState::with_root(root.join("session"));
        fs::create_dir_all(&session.root).expect("create session directory");
        let folder_token = session
            .create_folder_target(output.clone())
            .expect("register output folder");
        let first = session
            .prepare_save_in_folder(&folder_token, "../../混淆结果?.png")
            .expect("prepare first target");
        assert_eq!(first.name, "混淆结果_.png");
        session
            .write_save_target(&first.token, b"first-image")
            .expect("write first target");

        let second = session
            .prepare_save_in_folder(&folder_token, "混淆结果_.png")
            .expect("prepare second target");
        assert_eq!(second.name, "混淆结果_ (1).png");
        session
            .write_save_target(&second.token, b"second-image")
            .expect("write second target");

        assert_eq!(
            fs::read(output.join("混淆结果_.png")).expect("read first output"),
            b"first-image"
        );
        assert_eq!(
            fs::read(output.join("混淆结果_ (1).png")).expect("read second output"),
            b"second-image"
        );
        assert!(!root.join("混淆结果_.png").exists());
        session
            .release_folder(&folder_token)
            .expect("release folder");
        let _ = fs::remove_dir_all(root);
    }

    fn create_test_web(root: &Path) -> PathBuf {
        let web = root.join("web");
        fs::create_dir_all(web.join("js").join("desktop")).expect("create web directories");
        fs::write(
            web.join("index.html"),
            b"<!doctype html><div id=\"app\"></div>",
        )
        .expect("write web index");
        fs::write(web.join("js").join("app.js"), b"console.log('app');").expect("write app.js");
        fs::write(
            web.join("js").join("desktop").join("bridge.js"),
            b"console.log('bridge');",
        )
        .expect("write bridge.js");
        web
    }

    #[test]
    fn web_root_must_exist_next_to_executable() {
        let root = temp_dir("web-root");
        let portable = root.join("portable");
        fs::create_dir_all(&portable).expect("create portable directory");
        let executable = portable.join("Image Obfuscation Tool.exe");
        fs::write(&executable, b"test executable").expect("write placeholder executable");
        let web = create_test_web(&portable);

        assert_eq!(
            resolve_web_root_for_executable(&executable).expect("resolve sibling web root"),
            fs::canonicalize(&web).expect("canonical web root")
        );

        fs::remove_file(web.join("index.html")).expect("remove required index");
        let error =
            resolve_web_root_for_executable(&executable).expect_err("missing index must fail");
        assert!(error.contains("web"));
        assert!(error.contains("index.html"));
        assert!(
            error.contains("不使用内嵌回退") || error.contains("embedded fallback"),
            "unexpected web root error: {error}"
        );
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn web_protocol_serves_only_files_inside_web_root() {
        let root = temp_dir("web-serve");
        let web = create_test_web(&root);
        fs::write(root.join("secret.txt"), b"outside web root").expect("write outside file");
        let canonical = validate_web_root(&web).expect("validate web root");

        let get = |path: &str| {
            http::Request::builder()
                .method(http::Method::GET)
                .uri(format!("http://iotweb.localhost{path}"))
                .body(Vec::new())
                .expect("build request")
        };

        let index = serve_web_request(&canonical, &get("/"));
        assert_eq!(index.status(), http::StatusCode::OK);
        assert_eq!(
            index.headers().get(http::header::CONTENT_TYPE).unwrap(),
            "text/html; charset=utf-8"
        );
        assert!(index.body().starts_with(b"<!doctype html>"));

        let script = serve_web_request(&canonical, &get("/js/desktop/bridge.js"));
        assert_eq!(script.status(), http::StatusCode::OK);
        assert_eq!(
            script.headers().get(http::header::CONTENT_TYPE).unwrap(),
            "text/javascript; charset=utf-8"
        );

        let traversal = serve_web_request(&canonical, &get("/%2e%2e/secret.txt"));
        assert_eq!(traversal.status(), http::StatusCode::FORBIDDEN);
        assert!(!String::from_utf8_lossy(traversal.body()).contains("outside web root"));

        let missing = serve_web_request(&canonical, &get("/missing.js"));
        assert_eq!(missing.status(), http::StatusCode::NOT_FOUND);

        let post = serve_web_request(
            &canonical,
            &http::Request::builder()
                .method(http::Method::POST)
                .uri("http://iotweb.localhost/")
                .body(Vec::new())
                .expect("build request"),
        );
        assert_eq!(post.status(), http::StatusCode::METHOD_NOT_ALLOWED);

        let head = serve_web_request(
            &canonical,
            &http::Request::builder()
                .method(http::Method::HEAD)
                .uri("http://iotweb.localhost/index.html")
                .body(Vec::new())
                .expect("build request"),
        );
        assert_eq!(head.status(), http::StatusCode::OK);
        assert!(head.body().is_empty());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn zip_images_extract_to_executable_dot_cache_and_cleanup_on_delete() {
        let root = temp_dir("zip-cache");
        let portable = root.join("portable");
        fs::create_dir_all(&portable).expect("create portable directory");
        fs::write(portable.join("Image Obfuscation Tool.exe"), b"placeholder")
            .expect("write placeholder executable");
        let archive_path = root.join("images.zip");
        {
            let archive_file = File::create(&archive_path).expect("create zip archive");
            let mut writer = zip::ZipWriter::new(archive_file);
            let options = zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Deflated);
            writer
                .start_file("nested/first.png", options)
                .expect("start png entry");
            writer
                .write_all(b"\x89PNG\r\n\x1a\nfirst")
                .expect("write png entry");
            writer
                .start_file("../../escape.jpg", options)
                .expect("start traversal-named entry");
            writer
                .write_all(b"\xff\xd8\xff\xe0second")
                .expect("write jpeg entry");
            writer
                .start_file("notes.txt", options)
                .expect("start non-image entry");
            writer
                .write_all(b"not an image")
                .expect("write non-image entry");
            writer.finish().expect("finish zip archive");
        }

        let session_root = root.join("session");
        fs::create_dir_all(&session_root).expect("create session directory");
        let session = SessionState::with_roots(session_root, portable.join(".cache"));
        let inspected = session
            .inspect_paths(&[archive_path.to_string_lossy().into_owned()])
            .expect("inspect archive");
        assert_eq!(inspected.len(), 1);
        assert_eq!(inspected[0].kind, "archive");

        let extracted = session
            .extract_archive(&inspected[0].token)
            .expect("extract archive");
        assert_eq!(extracted.len(), 2);
        assert!(extracted.iter().all(|entry| entry.kind == "image"));
        assert!(extracted.iter().all(|entry| !entry.image_id.is_empty()));
        assert_eq!(extracted[0].name, "first.png");
        assert_eq!(extracted[1].name, "escape.jpg");
        assert!(!root.join("escape.jpg").exists());
        assert!(archive_path.exists());
        {
            let inner = session.lock().expect("lock session");
            assert!(inner.pending_archives.is_empty());
        }

        let first_path = owned_image_path(&session, &extracted[0].image_id);
        let second_path = owned_image_path(&session, &extracted[1].image_id);
        let cache_root = portable.join(".cache");
        assert!(first_path.starts_with(&cache_root));
        assert!(second_path.starts_with(&cache_root));
        assert!(first_path.exists());
        assert!(second_path.exists());

        session
            .delete_image(&extracted[0].image_id)
            .expect("delete extracted image");
        assert!(!first_path.exists());
        assert!(second_path.exists());
        assert_eq!(
            session
                .read_original(&extracted[1].image_id)
                .expect("read remaining archive image"),
            b"\xff\xd8\xff\xe0second"
        );

        session.cleanup();
        assert!(!session.zip_cache_root.exists());
        assert!(!cache_root.exists());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn sevenzip_engine_extracts_7z_images_into_dot_cache_and_cleans_up() {
        let root = temp_dir("7z-cache");
        let portable = root.join("portable");
        fs::create_dir_all(&portable).expect("create portable directory");
        let session_root = root.join("session");
        fs::create_dir_all(&session_root).expect("create session directory");
        let cache_root = portable.join(".cache");
        let session = SessionState::with_roots(session_root, cache_root.clone());
        let fixture = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests")
            .join("fixtures")
            .join("images.7z");

        let inspected = session
            .inspect_paths(&[fixture.to_string_lossy().into_owned()])
            .expect("inspect 7z fixture");
        assert_eq!(inspected.len(), 1);
        assert_eq!(inspected[0].kind, "archive");
        assert_eq!(inspected[0].mime, "application/x-7z-compressed");

        let extracted = session
            .extract_archive(&inspected[0].token)
            .expect("extract 7z fixture");
        assert_eq!(extracted.len(), 2);
        assert_eq!(extracted[0].name, "first.png");
        assert_eq!(extracted[1].name, "second.png");
        assert!(extracted.iter().all(|entry| !entry.image_id.is_empty()));
        assert!(extracted.iter().all(|entry| {
            entry.kind == "image"
                && entry.mime == "image/png"
                && entry.header.starts_with(b"\x89PNG\r\n\x1a\n")
        }));

        let paths: Vec<PathBuf> = extracted
            .iter()
            .map(|entry| owned_image_path(&session, &entry.image_id))
            .collect();
        assert!(paths.iter().all(|path| path.starts_with(&cache_root)));
        assert_eq!(
            paths
                .iter()
                .map(|path| fs::metadata(path).expect("read extracted metadata").len())
                .collect::<Vec<_>>(),
            vec![36823, 40154]
        );

        session
            .delete_image(&extracted[0].image_id)
            .expect("delete first extracted image");
        assert!(!paths[0].exists());
        assert!(paths[1].exists());
        assert!(fixture.exists());

        session.cleanup();
        assert!(!session.zip_cache_root.exists());
        assert!(!cache_root.exists());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn export_session_stages_and_packs_with_7zip_then_cleans_staging() {
        let root = temp_dir("native-export");
        let cache_base = root.join("portable").join(".cache");
        let session_root = cache_base.join("session-test");
        fs::create_dir_all(&session_root).expect("create session directory");
        let session = SessionState::with_roots(session_root, cache_base.clone());
        let first_source = root.join("first.png");
        let second_source = root.join("second.png");
        fs::write(&first_source, b"\x89PNG\r\n\x1a\nfirst-output").expect("write first source");
        fs::write(&second_source, b"\x89PNG\r\n\x1a\nsecond-output").expect("write second source");
        let entries = session
            .inspect_paths(&[
                first_source.to_string_lossy().into_owned(),
                second_source.to_string_lossy().into_owned(),
            ])
            .expect("inspect export sources");
        assert_eq!(entries.len(), 2);

        let output = root.join("exported.zip");
        fs::write(&output, b"old archive").expect("write existing target");
        let target = session
            .create_save_target(output.clone())
            .expect("create export target");
        let export_token = session
            .begin_export(&target.token, Some(0))
            .expect("begin export");
        session
            .stage_export(
                &export_token,
                &entries[0].image_id,
                "混淆结果.png",
                b"\x89PNG\r\n\x1a\nfirst-output",
            )
            .expect("stage first image");
        session
            .stage_export(
                &export_token,
                &entries[1].image_id,
                "second.png",
                b"\x89PNG\r\n\x1a\nsecond-output",
            )
            .expect("stage second image");
        let staging_directory = {
            let inner = session.lock().expect("lock session");
            inner
                .exports
                .get(&export_token)
                .expect("export session")
                .directory
                .clone()
        };
        assert!(staging_directory.starts_with(&cache_base));
        assert!(staging_directory.is_dir());
        assert_eq!(
            fs::read_dir(&staging_directory)
                .expect("list staging directory")
                .count(),
            2
        );

        session.finish_export(&export_token).expect("finish export");
        assert!(output.is_file());
        assert!(!staging_directory.exists());
        {
            let inner = session.lock().expect("lock session");
            assert!(inner.exports.is_empty());
            assert!(inner.save_targets.is_empty());
        }
        let archive_file = File::open(&output).expect("open exported ZIP");
        let mut archive = zip::ZipArchive::new(archive_file).expect("parse exported ZIP");
        assert_eq!(archive.len(), 2);
        assert_eq!(
            archive
                .by_name("混淆结果.png")
                .expect("find first ZIP entry")
                .size(),
            b"\x89PNG\r\n\x1a\nfirst-output".len() as u64
        );
        assert_eq!(
            archive
                .by_name("second.png")
                .expect("find second ZIP entry")
                .size(),
            b"\x89PNG\r\n\x1a\nsecond-output".len() as u64
        );

        // 取消导出时同时移除暂存目录与保存目标，不创建不完整的目标文件。
        let cancelled_output = root.join("cancelled.zip");
        let target = session
            .create_save_target(cancelled_output.clone())
            .expect("create cancelled export target");
        let export_token = session
            .begin_export(&target.token, Some(8))
            .expect("begin cancelled export");
        session
            .stage_export(
                &export_token,
                &entries[0].image_id,
                "cancelled.png",
                b"\x89PNG\r\n\x1a\ncancelled",
            )
            .expect("stage cancelled image");
        let staging_directory = {
            let inner = session.lock().expect("lock session");
            inner
                .exports
                .get(&export_token)
                .expect("cancelled export session")
                .directory
                .clone()
        };
        session.cancel_export(&export_token).expect("cancel export");
        assert!(!staging_directory.exists());
        assert!(!cancelled_output.exists());
        session.cleanup();
        let _ = fs::remove_dir_all(root);
    }
}
