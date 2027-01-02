// 图片混淆工具 — Windows Tauri 桌面桥接
// =============================================
// 仅桌面构建注入 window.__TAURI__；网页端 isDesktop 为 false，不改变任何既有流程。
// 原图只保存由 Rust 会话层登记的路径引用，当前图/缩略图写入本次启动的临时目录。

(function () {
    'use strict';

    const tauri = window.__TAURI__;
    const invoke = tauri && tauri.core && typeof tauri.core.invoke === 'function'
        ? tauri.core.invoke.bind(tauri.core)
        : null;
    // Android 也注入 Tauri 全局对象，必须与 Windows 桌面桥接分开判断；
    // 否则 Android WebView 会误走 7z / 窗口主题等桌面专属命令。
    const isAndroid = window.__APP_PLATFORM__ === 'android' ||
        (!!invoke && /Android/i.test(navigator.userAgent) && !/Windows NT/i.test(navigator.userAgent));
    const isDesktop = !!invoke && !isAndroid;
    const mediaBase = typeof window.__DESKTOP_MEDIA_BASE__ === 'string'
        ? window.__DESKTOP_MEDIA_BASE__
        : '';
    if (isDesktop) {
        // 在首屏样式生效前标记桌面端，避免品牌区域在样式加载后闪一下。
        document.documentElement.dataset.nativeDesktop = 'true';
    }

    /** 当前批量导出选中的目录 token；仅在连续保存多张图片期间有效。 */
    let activeSaveFolderToken = null;

    /**
     * 把 Rust 返回的错误码转换为界面可读的文案。
     * @param {unknown} error
     * @returns {Error}
     */
    function translateError(error) {
        const raw = error instanceof Error ? error.message : String(error || '');
        const separator = raw.indexOf(':');
        const code = separator >= 0 ? raw.slice(0, separator) : raw;
        const detail = separator >= 0 ? raw.slice(separator + 1) : '';
        let message;

        switch (code) {
            case 'SOURCE_UNAVAILABLE':
                message = t('desktop.sourceUnavailable', { name: detail });
                break;
            case 'FILE_UNAVAILABLE':
                message = t('desktop.fileUnavailable', { name: detail });
                break;
            case 'ORIGINAL_MISSING':
                message = t('desktop.originalMissing');
                break;
            case 'DIALOG_UNAVAILABLE':
                message = t('desktop.dialogUnavailable');
                break;
            case 'TEMP_WRITE_FAILED':
            case 'TEMP_READ_FAILED':
            case 'TEMP_DELETE_FAILED':
                message = t('desktop.tempFailed', { msg: detail || raw });
                break;
            case 'SAVE_FAILED':
                message = t('desktop.saveFailed', { msg: detail || raw });
                break;
            case 'ARCHIVE_ENGINE_MISSING':
            case 'ARCHIVE_ENGINE_FAILED':
                message = t('desktop.archiveEngineFailed', { msg: detail || raw });
                break;
            case 'ARCHIVE_OPEN_FAILED':
                message = t('desktop.errors.archiveOpenFailed', { name: detail || t('error.unknown') });
                break;
            case 'ARCHIVE_FILE_OPEN_FAILED':
                message = t('desktop.errors.archiveFileOpenFailed', { msg: detail || t('error.unknown') });
                break;
            case 'ARCHIVE_EXTRACT_FAILED':
                message = t('desktop.archiveFailed', { msg: detail || raw });
                break;
            case 'ARCHIVE_ENCRYPTED':
                message = t('desktop.errors.archiveEncrypted', { name: detail || t('error.unknown') });
                break;
            case 'ARCHIVE_REFERENCE_MISSING':
                message = t('desktop.errors.archiveReferenceMissing');
                break;
            case 'ARCHIVE_CACHE_FAILED':
                message = t('desktop.archiveCacheFailed', { msg: detail || raw });
                break;
            case 'CONFIG_WRITE_FAILED':
                message = t('desktop.errors.configWriteFailed', { msg: detail || t('error.unknown') });
                break;
            case 'EXPORT_PACK_FAILED':
                message = t('desktop.errors.exportPackFailed', { msg: detail || t('error.unknown') });
                break;
            case 'EXPORT_REPLACE_FAILED':
                message = t('desktop.errors.exportReplaceFailed', { msg: detail || t('error.unknown') });
                break;
            case 'EXPORT_STAGE_FAILED':
                message = t('desktop.errors.exportStageFailed', { msg: detail || t('error.unknown') });
                break;
            case 'FOLDER_MISSING':
                message = t('desktop.errors.folderMissing');
                break;
            case 'HEADER_READ_FAILED':
                message = t('desktop.errors.headerReadFailed', { msg: detail || t('error.unknown') });
                break;
            case 'INVALID_BODY':
                message = t('desktop.errors.invalidBody');
                break;
            case 'INVALID_FILTER':
                message = t('desktop.errors.invalidFilter');
                break;
            case 'INVALID_FOLDER':
                message = t('desktop.errors.invalidFolder');
                break;
            case 'INVALID_KIND':
                message = t('desktop.errors.invalidKind');
                break;
            case 'INVALID_SAVE_PATH':
                message = t('desktop.errors.invalidSavePath');
                break;
            case 'MISSING_HEADER':
                message = t('desktop.errors.missingHeader', { name: detail || t('error.unknown') });
                break;
            case 'OPEN_EXTERNAL_UNSUPPORTED':
                message = t('desktop.errors.openExternalUnsupported');
                break;
            case 'OPEN_EXTERNAL_INVALID_URL':
                message = t('desktop.errors.openExternalInvalidUrl', { msg: detail || t('error.unknown') });
                break;
            case 'OPEN_EXTERNAL_FAILED':
                message = t('desktop.errors.openExternalFailed', { msg: detail || t('error.unknown') });
                break;
            case 'SAVE_TARGET_MISSING':
                message = t('desktop.errors.saveTargetMissing');
                break;
            case 'SESSION_LOCKED':
                message = t('desktop.errors.sessionLocked');
                break;
            case 'SESSION_INIT_FAILED':
                message = t('desktop.errors.sessionInitFailed', { msg: detail || t('error.unknown') });
                break;
            case 'WINDOW_THEME_FAILED':
                message = t('desktop.errors.windowThemeFailed');
                break;
            default:
                message = detail || raw || t('error.unknown');
        }
        return new Error(message);
    }

    /**
     * @param {string} command
     * @param {Record<string, unknown>} [args]
     * @returns {Promise<any>}
     */
    async function call(command, args) {
        try {
            return await /** @type {Function} */ (invoke)(command, args);
        } catch (error) {
            throw translateError(error);
        }
    }

    /**
     * Tauri 原始响应可能是 ArrayBuffer 或 TypedArray，统一成 ArrayBuffer。
     * @param {unknown} value
     * @returns {ArrayBuffer}
     */
    function toArrayBuffer(value) {
        if (value instanceof ArrayBuffer) return value;
        if (ArrayBuffer.isView(value)) {
            return /** @type {ArrayBuffer} */ (value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength));
        }
        if (Array.isArray(value)) return new Uint8Array(value).buffer;
        return new ArrayBuffer(0);
    }

    /**
     * 桌面端仍沿用网页存储键格式，但只把 image_id 与缓存种类传给 Rust；
     * 文件路径和生命周期均由原生会话记录管理。
     * @param {string} key
     * @returns {{ imageId: string, kind: string } | null}
     */
    function parseStorageKey(key) {
        const matched = /^(original|current|thumb)_(.+)$/.exec(key || '');
        if (!matched) return null;
        return { kind: matched[1], imageId: matched[2] };
    }

    /**
     * 读取 storage 键对应的字节：原图按路径读取，current_ / thumb_ 读取派生缓存。
     * @param {string} key
     * @returns {Promise<ArrayBuffer | null>}
     */
    async function readStorageKey(key) {
        const target = parseStorageKey(key);
        if (!target) throw new Error(t('error.unknown'));
        if (mediaBase) {
            try {
                const response = await fetch(
                    mediaBase + '/' + target.kind + '?id=' + encodeURIComponent(target.imageId),
                    { cache: 'no-store' }
                );
                if (response.ok) return await response.arrayBuffer();
                if (response.status === 404 && target.kind !== 'original') return null;
            } catch (_) {
                // 回环服务不可用时回退到 Tauri IPC，保持原有错误语义。
            }
        }
        const value = target.kind === 'original'
            ? await call('desktop_read_image_original', { imageId: target.imageId })
            : await call('desktop_read_image_derived', { imageId: target.imageId, kind: target.kind });
        const bytes = toArrayBuffer(value);
        return bytes.byteLength > 0 ? bytes : null;
    }

    /**
     * 读取原图的轻量校验戳（大小 + 修改时间），用于校验内存预取是否仍是最新内容。
     * @param {string[]} imageIds
     * @returns {Promise<Record<string, string | null>>}
     */
    async function getOriginalStamps(imageIds) {
        if (!isDesktop || !Array.isArray(imageIds) || imageIds.length === 0) return {};
        return await call('desktop_original_stamps', { imageIds: imageIds });
    }

    /**
     * 用系统默认浏览器打开外部链接。
     * @param {string} url
     */
    async function openExternal(url) {
        if (!isDesktop) {
            // noopener 是 window.open 的标准特性名，不是拼写错误。
            // noinspection SpellCheckingInspection
            window.open(url, '_blank', 'noopener');
            return;
        }
        await call('desktop_open_external', { url: url });
    }

    /**
     * 同步原生标题栏的亮暗模式与颜色。
     * @param {'light'|'dark'|'system'} theme
     * @param {string} background
     * @param {string} foreground
     * @param {string} border
     */
    async function setWindowTheme(theme, background, foreground, border) {
        if (!isDesktop) return;
        await call('desktop_set_window_theme', {
            theme: theme,
            background: background,
            foreground: foreground,
            border: border,
        });
    }

    /**
     * 同步原生窗口标题。
     * @param {string} title
     */
    async function setWindowTitle(title) {
        if (!isDesktop) return;
        const normalized = String(title || '').trim();
        if (!normalized) return;
        await call('desktop_set_window_title', { title: normalized });
    }

    /**
     * @param {string} key
     * @param {Blob} blob
     */
    async function writeTemp(key, blob) {
        const target = parseStorageKey(key);
        if (!target || target.kind === 'original') throw new Error(t('error.unknown'));
        const bytes = new Uint8Array(await blob.arrayBuffer());
        try {
            await invoke('desktop_write_image_derived', bytes, {
                headers: {
                    'x-image-id': target.imageId,
                    'x-derived-kind': target.kind,
                },
            });
        } catch (error) {
            throw translateError(error);
        }
    }

    /**
     * @param {string} key
     */
    async function deleteStorageKey(key) {
        const target = parseStorageKey(key);
        if (!target) throw new Error(t('error.unknown'));
        if (target.kind === 'original') {
            await deleteImage(target.imageId);
            return;
        }
        await call('desktop_delete_image_derived', { imageId: target.imageId, kind: target.kind });
    }

    /**
     * 删除 Rust 会话图片记录及全部应用拥有的缓存文件。
     * @param {string} imageId
     */
    async function deleteImage(imageId) {
        await call('desktop_delete_image', { imageId });
    }

    /**
     * 原生确认框：用于清除配置、替换或删除自定义语言等高危操作。
     * 返回 true 表示用户确认；取消或关闭返回 false。
     * @param {string} message
     * @returns {Promise<boolean>}
     */
    async function confirmAction(message) {
        if (!isDesktop) return window.confirm(message);
        return await call('desktop_confirm', {
            title: t('desktop.confirmTitle'),
            message,
            okLabel: t('desktop.confirmOk'),
            cancelLabel: t('desktop.confirmCancel'),
        });
    }

    async function clearSession() {
        await call('desktop_clear_session');
    }

    /**
     * @returns {Promise<{ bytes: number, files: number }>}
     */
    async function getSessionUsage() {
        return await call('desktop_session_usage');
    }

    /**
     * 从原始字节生成一次性的原生图片描述对象，避免把整个文件读入 JS 后才导入。
     * @param {{ imageId: string, name: string, size: number, mime: string, header: number[] }} entry
     */
    function createNativeImageSource(entry) {
        const source = {
            name: entry.name,
            type: entry.mime || '',
            size: entry.size || 0,
            lastModified: Date.now(),
            __desktopFile: entry,
        };
        return /** @type {File} */ (/** @type {unknown} */ (source));
    }

    /**
     * 校验导入描述并生成图片元数据；原图记录已经由 Rust 按 imageId 登记。
     * 该函数由 prepareImageData 在桌面分支调用，并复用网页端的像素/格式逻辑。
     * @param {string} id
     * @param {File} file
     * @returns {Promise<AppImageData>}
     */
    async function prepareImageReference(id, file) {
        const source = /** @type {any} */ (file);
        const entry = source.__desktopFile;
        const header = new Uint8Array(entry.header || []);
        const mime = entry.mime || source.type || '';

        if (!entry.imageId || id !== entry.imageId) {
            throw new Error(t('desktop.invalidImage', { name: source.name }));
        }
        if (!isValidImageBytes(header)) {
            await call('desktop_delete_image', { imageId: id }).catch(function () {});
            throw new Error(t('desktop.invalidImage', { name: source.name }));
        }

        let registered = false;
        try {
            let width = 0;
            let height = 0;
            const headerBlob = new Blob([header], { type: mime });
            const headerDimensions = await readImageDimensionsFromBlobHeader(headerBlob);
            if (headerDimensions) {
                width = headerDimensions.width;
                height = headerDimensions.height;
            } else {
                // 仅当文件头不足以解析尺寸时才读取完整原文件，并立即关闭 ImageBitmap。
                const bytes = await readStorageKey(`original_${id}`);
                if (!bytes) throw new Error(t('desktop.originalMissing'));
                const bitmap = await createImageBitmap(
                    new Blob([bytes], { type: mime }),
                    { premultiplyAlpha: 'none' }
                );
                try {
                    width = bitmap.width;
                    height = bitmap.height;
                } finally {
                    bitmap.close();
                }
            }

            await storage.registerOriginal(id, mime);
            const metadata = {
                id,
                name: source.name,
                originalName: source.name,
                scrambleLevel: 0,
                size: entry.size || source.size || 0,
                width,
                height,
                format: mime ? mime.split('/')[1].toUpperCase() : 'UNKNOWN',
            };
            registered = true;
            return metadata;
        } finally {
            if (!registered) {
                await call('desktop_delete_image', { imageId: id }).catch(function () {});
            }
        }
    }

    /**
     * 普通图片直接登记路径；归档交给 7z.dll 流式解压到 EXE 同级 .cache，
     * 再把解压出的图片作为路径引用交给 handleFiles。
     * @param {string[]} paths
     */
    async function importPaths(paths) {
        if (!isDesktop || !paths || paths.length === 0) return;
        /** @type {DesktopImportEntry[]} */
        const entries = await call('desktop_inspect_paths', { paths });
        /** @type {any[]} */
        const files = [];
        let emptyArchiveCount = 0;

        for (const entry of entries) {
            if (entry.kind === 'archive') {
                if (batchStatusEl) {
                    batchStatusEl.innerHTML = '<div class="loading"></div> ' + t('desktop.extractingArchive');
                }
                /** @type {DesktopImportEntry[]} */
                let extracted;
                try {
                    extracted = await call('desktop_extract_archive', { token: entry.token });
                } catch (error) {
                    // 解压失败时不能把状态栏永久留在“正在解压压缩包...”。
                    if (batchStatusEl) batchStatusEl.innerHTML = '';
                    throw error;
                }
                if (extracted.length === 0) {
                    emptyArchiveCount++;
                } else {
                    for (const item of extracted) files.push(createNativeImageSource(item));
                }
            } else if (entry.kind === 'image') {
                files.push(createNativeImageSource(entry));
            } else {
                // 与原网页端一样：不支持的条目计入失败数量，而不是静默忽略。
                files.push(new File([], entry.name, { type: '' }));
            }
        }

        // 在 handleFiles 建立界面状态的同时预取原图，导入完成后首次批量处理无需再等整图传输。
        const prefetchTargets = [];
        for (const file of files) {
            const source = /** @type {any} */ (file).__desktopFile;
            if (!source || !source.imageId) continue;
            prefetchTargets.push({
                id: source.imageId,
                size: Number(source.size) || 0,
                mime: source.mime || file.type || ''
            });
        }
        const prefetchPromise = prefetchTargets.length > 0 && typeof storage !== 'undefined' && storage.native
            ? storage.prefetchOriginals(prefetchTargets).catch(function () {})
            : null;
        try {
            if (files.length > 0) {
                await handleFiles(files);
            } else if (emptyArchiveCount > 0) {
                if (batchStatusEl) batchStatusEl.innerHTML = '';
                showTempStatus(t('desktop.noImagesInArchive'), 3000);
            }
        } finally {
            if (prefetchPromise) await prefetchPromise;
        }
    }

    /**
     * 打开原生文件选择器并导入选中的图片 / ZIP。
     */
    async function pickAndImport() {
        if (!isDesktop) return;
        const paths = await call('desktop_pick_import_files', {
            title: t('desktop.pickImportTitle'),
            filterName: t('desktop.importFilter'),
        });
        if (paths && paths.length > 0) await importPaths(paths);
    }

    /**
     * @param {Blob} blob
     * @param {string} fileName
     * @returns {Promise<boolean>} false 表示用户取消
     */
    async function saveBlob(blob, fileName) {
        if (!isDesktop) return false;
        const extension = (fileName.split('.').pop() || 'bin').toLowerCase();
        /** @type {{ token: string, name: string } | null} */
        let target = null;

        if (activeSaveFolderToken) {
            target = await call('desktop_prepare_save_in_folder', {
                folderToken: activeSaveFolderToken,
                fileName,
            });
        } else {
            target = await call('desktop_pick_save_file', {
                title: t('desktop.saveAsTitle'),
                suggestedName: fileName,
                filterName: t('desktop.outputFilter', { ext: extension.toUpperCase() }),
                extensions: [extension],
            });
            if (!target) return false;
        }

        try {
            const bytes = new Uint8Array(await blob.arrayBuffer());
            try {
                await invoke('desktop_write_save_target', bytes, {
                    headers: { 'x-save-token': target.token },
                });
            } catch (error) {
                throw translateError(error);
            }
            return true;
        } finally {
            await call('desktop_cancel_save_target', { token: target.token }).catch(function () {});
        }
    }

    /**
     * 将转码后的单张图片写入 Rust 导出暂存目录。
     * @param {string} exportToken
     * @param {string} imageId
     * @param {string} entryName
     * @param {Blob} blob
     */
    async function stageExportEntry(exportToken, imageId, entryName, blob) {
        const bytes = new Uint8Array(await blob.arrayBuffer());
        try {
            await invoke('desktop_export_stage', bytes, {
                headers: {
                    'x-export-token': exportToken,
                    'x-image-id': imageId,
                    'x-entry-name': encodeURIComponent(entryName),
                },
            });
        } catch (error) {
            throw translateError(error);
        }
    }

    /**
     * 读取单张图片的当前版本，并处理导出前的格式可用性检查。
     * @param {AppImageData} imageData
     * @param {string} targetFormat
     * @param {boolean} webpSupported
     * @returns {Promise<Blob | null>}
     */
    async function readDesktopExportBlob(imageData, targetFormat, webpSupported) {
        const blob = await storage.getCurrent(imageData.id);
        if (!blob) {
            logError(imageData.name, t('error.dataMissing'));
            return null;
        }
        if (targetFormat === 'webp' && !webpSupported) {
            logError(imageData.name, t('error.webpUnsupported'));
            return null;
        }
        return blob;
    }

    /**
     * 桌面端导出 ZIP：逐张转码到 Rust 会话暂存目录，最后交给 7z.dll 打包，
     * 不再把整批压缩块保留在 JS 内存中；网页端继续使用 fflate。
     * @param {string} format
     */
    async function saveImagesAsZip(format) {
        if (!isDesktop) return;
        const targetIds = guardEmptySelection();
        if (!targetIds) return;
        if (batchStatusEl) {
            batchStatusEl.innerHTML = '<div class="loading"></div> ' + t('progress.preparingZip', { n: targetIds.length });
        }

        const targetFormat = format.toLowerCase();
        const webpSupported = targetFormat === 'webp' ? await isWebPSupported() : false;
        const storeWithoutDeflate = targetFormat === 'png' || targetFormat === 'jpg' ||
            targetFormat === 'jpeg' || targetFormat === 'webp';
        const compressionMethod = storeWithoutDeflate ? 0 : 8;
        const timestamp = new Date().toISOString().slice(0, 19).replace(/:/g, '-');
        const archiveName = t('zip.fileNamePrefix') + '_' + timestamp + '.zip';
        /** @type {{ token: string, name: string } | null} */
        let target = null;
        let exportToken = '';
        let completed = false;

        try {
            target = await call('desktop_pick_save_file', {
                title: t('desktop.saveAsTitle'),
                suggestedName: archiveName,
                filterName: t('desktop.outputFilter', { ext: 'ZIP' }),
                extensions: ['zip'],
            });
            if (!target) {
                if (batchStatusEl) batchStatusEl.innerHTML = '';
                return;
            }

            exportToken = await call('desktop_export_begin', {
                saveToken: target.token,
                compressionMethod,
            });
            const usedNames = new Set();
            let successCount = 0;
            let failureCount = 0;
            let processedCount = 0;

            for (const imageId of targetIds) {
                processedCount++;
                if (processedCount % 5 === 0 || processedCount === targetIds.length) {
                    updateProgressStatus(batchStatusEl, processedCount, targetIds.length, 'action.compress');
                }
                const imageData = images.find(item => item.id === imageId);
                if (!imageData) {
                    failureCount++;
                    continue;
                }
                try {
                    const blob = await readDesktopExportBlob(imageData, targetFormat, webpSupported);
                    if (!blob) {
                        failureCount++;
                        continue;
                    }

                    const outputBlob = await convertImageBlob(blob, targetFormat);
                    const ext = getOutputExtension(targetFormat);
                    const statusSuffix = getStatusInfo(imageData.scrambleLevel).suffix;
                    let entryName = `${imageData.name.replace(/\.[^/.]+$/, '').replace(/[\\/:*?"<>|]/g, '_')}_${statusSuffix}.${ext}`;
                    if (usedNames.has(entryName)) {
                        let counter = 2;
                        const baseName = entryName.slice(0, -(ext.length + 1));
                        while (usedNames.has(`${baseName}_${counter}.${ext}`)) counter++;
                        entryName = `${baseName}_${counter}.${ext}`;
                    }
                    usedNames.add(entryName);
                    await stageExportEntry(exportToken, imageData.id, entryName, outputBlob);
                    successCount++;
                } catch (error) {
                    failureCount++;
                    logError(imageData.name, t('log.zip.failed', { msg: (error && error.message) || t('error.unknown') }));
                }
            }

            if (successCount === 0) {
                showTempStatus(t('zip.noImagesToPack'), 3000);
                return;
            }

            if (batchStatusEl) {
                batchStatusEl.innerHTML = '<div class="loading"></div> ' + t('progress.finishingZip');
            }
            await new Promise(resolve => setTimeout(resolve, 10));
            await call('desktop_export_finish', { exportToken });
            completed = true;
            showTempStatus(t('zip.packDone', {
                n: successCount,
                extra: failureCount ? t('zip.packFailedPart', { n: failureCount }) : '',
            }), 3000);
        } catch (error) {
            const message = (error && error.message) || t('error.unknown');
            if (batchStatusEl) batchStatusEl.innerHTML = '';
            showTempStatus(t('zip.createFailed', { msg: message }), 3000);
            logError(t('log.zip.label'), t('log.zip.createFailed', { msg: message }));
        } finally {
            if (exportToken && !completed) {
                await call('desktop_export_cancel', { exportToken }).catch(function () {});
            }
            if (target) {
                await call('desktop_cancel_save_target', { token: target.token }).catch(function () {});
            }
        }
    }

    /**
     * 批量保存图片时只选择一次目录；单张图片仍使用“另存为”对话框。
     * @param {number} targetCount
     * @returns {Promise<boolean>} false 表示用户取消
     */
    async function beginImageSaveBatch(targetCount) {
        if (!isDesktop || targetCount <= 1) return true;
        const token = await call('desktop_pick_save_folder', {
            title: t('desktop.pickExportFolder'),
        });
        if (!token) return false;
        activeSaveFolderToken = String(token);
        return true;
    }

    async function endImageSaveBatch() {
        const token = activeSaveFolderToken;
        activeSaveFolderToken = null;
        if (token) await call('desktop_release_folder', { folderToken: token }).catch(function () {});
    }

    /**
     * @param {boolean} on
     */
    function setDragHighlight(on) {
        const mainArea = document.getElementById('mainArea');
        if (mainArea) mainArea.classList.toggle('is-drag-over', on);
    }

    /**
     * 只拦截主界面导入入口；原生拖放由 Tauri 事件提供真实路径。
     */
    async function init() {
        if (!isDesktop) return;

        // 桌面端屏蔽网页右键菜单。
        document.addEventListener('contextmenu', function (event) {
            event.preventDefault();
        }, true);

        function syncNativeWindowTitle() {
            if (!document.title) return;
            void setWindowTitle(document.title).catch(function (error) {
                logWarn(t('desktop.label'), error.message || String(error));
            });
        }

        window.addEventListener('i18n:changed', syncNativeWindowTitle);
        if (typeof I18n !== 'undefined' && I18n._ready) {
            I18n._ready.then(syncNativeWindowTitle).catch(function () {});
        }
        syncNativeWindowTitle();

        /**
         * 外部 http/https 链接交给系统默认浏览器，避免在桌面窗口内打开新页面。
         * @param {MouseEvent} event
         */
        function handleExternalLink(event) {
            if (event.type === 'auxclick' && event.button !== 1) return;
            const target = event.target instanceof Element ? event.target : null;
            const anchor = target
                ? /** @type {HTMLAnchorElement | null} */ (target.closest('a[href]'))
                : null;
            if (!anchor) return;
            let url;
            try {
                url = new URL(anchor.href);
            } catch (error) {
                return;
            }
            if (url.protocol !== 'http:' && url.protocol !== 'https:') return;
            // 同源锚点（如仅用于触发页内逻辑的 href="#"）不是外链，交还页面自己的处理器。
            if (url.origin === window.location.origin) return;
            event.preventDefault();
            event.stopPropagation();
            void openExternal(url.href).catch(function (error) {
                logError(t('desktop.label'), error.message || String(error));
            });
        }

        document.addEventListener('click', handleExternalLink, true);
        document.addEventListener('auxclick', handleExternalLink, true);

        // 捕获阶段阻止隐藏 file input 的浏览器选择器，改用带真实路径的原生对话框。
        document.addEventListener('click', function (event) {
            const target = event.target instanceof Element ? event.target : null;
            if (!target) return;
            const proxy = target.closest('[data-proxy="add-images"]');
            const isFileInput = target.id === 'add-images';
            if (!proxy && !isFileInput) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            void pickAndImport().catch(function (error) {
                showTempStatus(t('desktop.importFailed', { msg: error.message || error }), 3000);
                logError(t('desktop.label'), error.message || String(error));
            });
        }, true);

        const eventApi = tauri && tauri.event;
        if (!eventApi || typeof eventApi.listen !== 'function') return;
        try {
            await eventApi.listen('tauri://drag-enter', function () { setDragHighlight(true); });
            await eventApi.listen('tauri://drag-over', function () { setDragHighlight(true); });
            await eventApi.listen('tauri://drag-leave', function () { setDragHighlight(false); });
            await eventApi.listen('tauri://drag-drop', function (event) {
                setDragHighlight(false);
                const paths = event && event.payload && event.payload.paths;
                if (!Array.isArray(paths) || paths.length === 0) return;
                void importPaths(paths).catch(function (error) {
                    showTempStatus(t('desktop.importFailed', { msg: error.message || error }), 3000);
                    logError(t('desktop.label'), error.message || String(error));
                });
            });
        } catch (error) {
            logWarn(t('desktop.label'), t('desktop.dragUnavailable', { msg: error.message || error }));
        }
    }

    window.DesktopBridge = {
        isDesktop,
        init,
        importPaths,
        pickAndImport,
        prepareImageReference,
        readStorageKey,
        getOriginalStamps,
        openExternal,
        setWindowTheme,
        setWindowTitle,
        writeTemp,
        deleteStorageKey,
        deleteImage,
        confirmAction,
        clearSession,
        getSessionUsage,
        saveBlob,
        saveImagesAsZip,
        beginImageSaveBatch,
        endImageSaveBatch,
    };
    if (isDesktop) {
        document.addEventListener('DOMContentLoaded', function () { void init(); });
    }
})();
