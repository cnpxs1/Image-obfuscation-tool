//! Windows 端会话状态、暂存文件、导出与配置管理。

use std::{
    collections::{BTreeMap, HashMap},
    fs,
    path::{Path, PathBuf},
    sync::{Mutex, MutexGuard},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use super::files::{
    detect_mime, is_archive_extension, is_archive_mime, now_millis, read_prefix,
    remove_file_if_exists, sanitize_file_name, unique_save_path, unsupported_entry, ImportEntry,
    ImportKind, SaveTarget, Usage, IMPORT_HEADER_BYTES,
};
use super::sevenzip;

pub(super) const STALE_SESSION_AGE: Duration = Duration::from_secs(24 * 60 * 60);
pub(super) const CONFIG_FILE_NAME: &str = "config.json";

pub(super) enum ImageSource {
    /// 用户原始文件，只登记路径，绝不删除或覆盖。
    External(PathBuf),
    /// 从归档解压到 EXE 同级 `.cache` 的文件，随图片一起清理。
    Owned(PathBuf),
}

impl ImageSource {
    pub(super) fn path(&self) -> &Path {
        match self {
            Self::External(path) | Self::Owned(path) => path,
        }
    }
}

pub(super) struct ImageRecord {
    pub(super) name: String,
    pub(super) source: ImageSource,
    pub(super) current: Option<PathBuf>,
    pub(super) thumb: Option<PathBuf>,
}

#[derive(Clone, Copy)]
pub(super) enum DerivedKind {
    Current,
    Thumb,
}

impl DerivedKind {
    pub(super) fn parse(value: &str) -> Result<Self, String> {
        match value {
            "current" => Ok(Self::Current),
            "thumb" => Ok(Self::Thumb),
            _ => Err("INVALID_KIND:".to_string()),
        }
    }

    pub(super) fn label(self) -> &'static str {
        match self {
            Self::Current => "current",
            Self::Thumb => "thumb",
        }
    }
}

pub(super) struct ExportEntry {
    pub(super) path: PathBuf,
    pub(super) name: String,
}

pub(super) struct ExportSession {
    pub(super) save_token: String,
    pub(super) directory: PathBuf,
    pub(super) entries: Vec<ExportEntry>,
    pub(super) zip_method: Option<u32>,
}

pub(super) struct PendingExtract {
    pub(super) path: PathBuf,
    pub(super) display_name: String,
    pub(super) size: u64,
    pub(super) mime: String,
    pub(super) header: Vec<u8>,
}

#[derive(Default)]
pub(super) struct SessionInner {
    /// 以图片 ID 为主键的桌面会话记录，图片文件生命周期都在 Rust 侧管理。
    pub(super) images: HashMap<String, ImageRecord>,
    /// 尚未解压的归档 token → 原归档路径。解压时立即消费。
    pub(super) pending_archives: HashMap<String, PathBuf>,
    /// 桌面端导出会话：暂存已转码的图片，完成后交给 7z.dll 打包。
    pub(super) exports: HashMap<String, ExportSession>,
    /// 保存对话框确认过的目标路径。写入前不创建/覆盖文件。
    pub(super) save_targets: HashMap<String, PathBuf>,
    /// 批量导出时用户选择的目录。
    pub(super) folders: HashMap<String, PathBuf>,
    pub(super) counter: u64,
    pub(super) nonce: u128,
}

impl SessionInner {
    pub(super) fn next_id(&mut self, prefix: &str) -> String {
        self.counter += 1;
        format!("{prefix}{:x}-{:x}", self.nonce, self.counter)
    }
}

pub(super) struct SessionState {
    pub(super) root: PathBuf,
    pub(super) zip_cache_base: PathBuf,
    pub(super) zip_cache_root: PathBuf,
    pub(super) config_path: PathBuf,
    pub(super) inner: Mutex<SessionInner>,
}

impl SessionState {
    #[cfg(test)]
    pub(super) fn with_root(root: PathBuf) -> Self {
        let zip_cache_base = root.join(".cache");
        Self::with_roots(root, zip_cache_base)
    }

    pub(super) fn with_roots(root: PathBuf, zip_cache_base: PathBuf) -> Self {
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

    pub(super) fn lock(&self) -> Result<MutexGuard<'_, SessionInner>, String> {
        self.inner.lock().map_err(|_| "SESSION_LOCKED:".to_string())
    }

    pub(super) fn inspect_paths(&self, paths: &[String]) -> Result<Vec<ImportEntry>, String> {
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
    pub(super) fn extract_archive(&self, token: &str) -> Result<Vec<ImportEntry>, String> {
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
    pub(super) fn read_original(&self, image_id: &str) -> Result<Vec<u8>, String> {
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
    pub(super) fn original_stamp(&self, image_id: &str) -> Option<String> {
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
    pub(super) fn write_image_derived(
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
    pub(super) fn read_image_derived(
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
    pub(super) fn delete_image_derived(
        &self,
        image_id: &str,
        kind: DerivedKind,
    ) -> Result<(), String> {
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
    pub(super) fn delete_image(&self, image_id: &str) -> Result<(), String> {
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

    pub(super) fn clear_session(&self) -> Result<(), String> {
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

    pub(super) fn remove_empty_archive_cache_dirs(&self) {
        let _ = fs::remove_dir(&self.zip_cache_root);
        let _ = fs::remove_dir(&self.zip_cache_base);
    }

    pub(super) fn session_usage(&self) -> Result<Usage, String> {
        let mut usage = directory_usage(&self.root)?;
        let archive_usage = directory_usage(&self.zip_cache_root)?;
        usage.bytes = usage.bytes.saturating_add(archive_usage.bytes);
        usage.files = usage.files.saturating_add(archive_usage.files);
        Ok(usage)
    }

    /// 读取 EXE 同级的 JSON 配置。文件不存在或格式无效时使用空配置。
    pub(super) fn read_config(&self) -> BTreeMap<String, String> {
        let Ok(bytes) = fs::read(&self.config_path) else {
            return BTreeMap::new();
        };
        serde_json::from_slice(&bytes).unwrap_or_else(|error| {
            eprintln!("Failed to read config, using defaults: {error}");
            BTreeMap::new()
        })
    }

    /// 以格式化 JSON 原子替换 EXE 同级的配置文件。
    pub(super) fn save_config(&self, config: BTreeMap<String, String>) -> Result<(), String> {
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

    pub(super) fn create_save_target(&self, path: PathBuf) -> Result<SaveTarget, String> {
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

    pub(super) fn write_save_target(&self, token: &str, bytes: &[u8]) -> Result<(), String> {
        let path = {
            let mut inner = self.lock()?;
            inner
                .save_targets
                .remove(token)
                .ok_or_else(|| "SAVE_TARGET_MISSING:".to_string())?
        };
        fs::write(&path, bytes).map_err(|error| format!("SAVE_FAILED:{error}"))
    }

    pub(super) fn cancel_save_target(&self, token: &str) -> Result<(), String> {
        let mut inner = self.lock()?;
        inner.save_targets.remove(token);
        Ok(())
    }

    pub(super) fn create_folder_target(&self, path: PathBuf) -> Result<String, String> {
        if !path.is_dir() {
            return Err("INVALID_FOLDER:".to_string());
        }
        let mut inner = self.lock()?;
        let token = inner.next_id("d");
        inner.folders.insert(token.clone(), path);
        Ok(token)
    }

    pub(super) fn prepare_save_in_folder(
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

    pub(super) fn release_folder(&self, token: &str) -> Result<(), String> {
        let mut inner = self.lock()?;
        inner.folders.remove(token);
        Ok(())
    }

    /// 开始一次 Rust 侧导出：暂存目录由会话拥有，完成或取消后整体删除。
    pub(super) fn begin_export(
        &self,
        save_token: &str,
        zip_method: Option<u32>,
    ) -> Result<String, String> {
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
    pub(super) fn stage_export(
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

    pub(super) fn cancel_export(&self, export_token: &str) -> Result<(), String> {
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
    pub(super) fn finish_export(&self, export_token: &str) -> Result<(), String> {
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

    pub(super) fn cleanup(&self) {
        let _ = fs::remove_dir_all(&self.root);
        let _ = fs::remove_dir_all(&self.zip_cache_root);
        let _ = fs::remove_dir(&self.zip_cache_base);
    }
}

pub(super) fn directory_usage(root: &Path) -> Result<Usage, String> {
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

pub(super) fn temporary_sibling_path(target: &Path) -> Result<PathBuf, String> {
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

pub(super) fn replace_file_atomically(source: &Path, target: &Path) -> Result<(), String> {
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

pub(super) fn cleanup_stale_sessions(base: &Path) {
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

pub(super) fn create_session() -> Result<SessionState, String> {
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
