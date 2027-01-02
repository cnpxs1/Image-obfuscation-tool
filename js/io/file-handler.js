// 图片混淆工具 — 文件导入处理（拖放/选择/ZIP）
/* global isProcessing:writable -- 跨文件共享，声明在 app.js */
// =============================================
// 文件处理
// =============================================

    /**
     * @param {Uint8Array<ArrayBufferLike>} data
     */
    function isValidImageBytes(data) {
        if (!data || data.length < 4) return false;
        const b = data; // 别名，便于书写

        // JPEG: FF D8 FF
        if (b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF) return true;

        // PNG: 89 50 4E 47 0D 0A 1A 0A
        if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4E && b[3] === 0x47) return true;

        // GIF: 47 49 46 38 (GIF87a / GIF89a)
        if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return true;

        // BMP: 42 4D
        if (b[0] === 0x42 && b[1] === 0x4D) return true;

        // WebP: 52 49 46 46 ... 57 45 42 50 (RIFF....WEBP)
        return b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46
            && data.length >= 12
            && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50;
    }

    // JPEG 的 SOF/EXIF 可能位于较大的 APP 段之后，读取前 512KB 足够覆盖常见文件；
    // 仍未找到尺寸时回退 createImageBitmap 完整解码。
    const IMAGE_HEADER_SCAN_BYTES = 512 * 1024;

    /**
     * 仅从已读取的文件头字节解析图片尺寸。
     * 支持 PNG / JPEG / GIF / BMP / WebP；未知格式或结构不完整时返回 null。
     * JPEG 会解析 EXIF Orientation，并对旋转 90° 的类型交换宽高，与浏览器解码尺寸保持一致。
     * @param {Uint8Array} bytes
     * @returns {{width: number, height: number} | null}
     */
    function parseImageDimensionsFromHeader(bytes) {
        const len = bytes.length;
        if (len < 10) return null;
        const u16le = (/** @type {number} */ off) => bytes[off] | (bytes[off + 1] << 8);
        const i32le = (/** @type {number} */ off) =>
            (bytes[off] | (bytes[off + 1] << 8) | (bytes[off + 2] << 16) | (bytes[off + 3] << 24));
        const u32le = (/** @type {number} */ off) => i32le(off) >>> 0;
        const u32be = (/** @type {number} */ off) =>
            ((bytes[off] << 24) | (bytes[off + 1] << 16) | (bytes[off + 2] << 8) | bytes[off + 3]) >>> 0;

        // PNG：IHDR 必须位于第一个数据块
        if (len >= 24 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47 &&
            bytes[4] === 0x0D && bytes[5] === 0x0A && bytes[6] === 0x1A && bytes[7] === 0x0A &&
            bytes[12] === 0x49 && bytes[13] === 0x48 && bytes[14] === 0x44 && bytes[15] === 0x52) {
            const width = u32be(16), height = u32be(20);
            return width > 0 && height > 0 ? { width, height } : null;
        }

        // GIF87a / GIF89a
        if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
            const width = u16le(6), height = u16le(8);
            return width > 0 && height > 0 ? { width, height } : null;
        }

        // BMP：BITMAPCOREHEADER(12) 用 16 位宽高，其余 DIB 头用 32 位宽高（高度可为负）
        if (bytes[0] === 0x42 && bytes[1] === 0x4D && len >= 26) {
            const dibSize = u32le(14);
            let width, height;
            if (dibSize === 12) {
                width = u16le(18);
                height = u16le(20);
            } else if (dibSize >= 40) {
                width = i32le(18);
                height = Math.abs(i32le(22));
            } else {
                return null;
            }
            return width > 0 && height > 0 ? { width, height } : null;
        }

        // WebP：扩展格式 VP8X 与单帧 VP8 / VP8L 分别解析
        if (len >= 30 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
            bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
            if (bytes[12] === 0x56 && bytes[13] === 0x50 && bytes[14] === 0x38 && bytes[15] === 0x58) {
                const width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
                const height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
                return width > 0 && height > 0 ? { width, height } : null;
            }
            if (bytes[12] === 0x56 && bytes[13] === 0x50 && bytes[14] === 0x38 && bytes[15] === 0x20 &&
                bytes[23] === 0x9D && bytes[24] === 0x01 && bytes[25] === 0x2A) {
                const width = (bytes[26] | (bytes[27] << 8)) & 0x3FFF;
                const height = (bytes[28] | (bytes[29] << 8)) & 0x3FFF;
                return width > 0 && height > 0 ? { width, height } : null;
            }
            if (bytes[12] === 0x56 && bytes[13] === 0x50 && bytes[14] === 0x38 && bytes[15] === 0x4C &&
                bytes[20] === 0x2F) {
                const width = 1 + (((bytes[21] | (bytes[22] << 8)) & 0x3FFF));
                const height = 1 + (((bytes[22] >> 6) | (bytes[23] << 2) | (bytes[24] << 10)) & 0x3FFF);
                return width > 0 && height > 0 ? { width, height } : null;
            }
            return null;
        }

        // JPEG：按段扫描，读取 SOF 尺寸与 APP1 中的 EXIF Orientation
        if (bytes[0] === 0xFF && bytes[1] === 0xD8) {
            const readU16 = (/** @type {number} */ off, /** @type {boolean} */ little) => little
                ? (bytes[off] | (bytes[off + 1] << 8))
                : ((bytes[off] << 8) | bytes[off + 1]);
            const readU32 = (/** @type {number} */ off, /** @type {boolean} */ little) => little
                ? ((bytes[off] | (bytes[off + 1] << 8) | (bytes[off + 2] << 16) | (bytes[off + 3] << 24)) >>> 0)
                : (((bytes[off] << 24) | (bytes[off + 1] << 16) | (bytes[off + 2] << 8) | bytes[off + 3]) >>> 0);
            const parseExifOrientation = (/** @type {number} */ start, /** @type {number} */ end) => {
                if (end - start < 14) return 0;
                if (bytes[start] !== 0x45 || bytes[start + 1] !== 0x78 || bytes[start + 2] !== 0x69 ||
                    bytes[start + 3] !== 0x66 || bytes[start + 4] !== 0 || bytes[start + 5] !== 0) return 0;
                const tiff = start + 6;
                const little = bytes[tiff] === 0x49 && bytes[tiff + 1] === 0x49;
                const big = bytes[tiff] === 0x4D && bytes[tiff + 1] === 0x4D;
                if ((!little && !big) || tiff + 8 > end) return 0;
                if (readU16(tiff + 2, little) !== 42) return 0;
                const ifd = tiff + readU32(tiff + 4, little);
                if (ifd < tiff || ifd + 2 > end) return 0;
                const count = readU16(ifd, little);
                for (let i = 0; i < count; i++) {
                    const entry = ifd + 2 + i * 12;
                    if (entry + 12 > end) break;
                    if (readU16(entry, little) === 0x0112 &&
                        readU16(entry + 2, little) === 3 && readU32(entry + 4, little) >= 1) {
                        const value = readU16(entry + 8, little);
                        if (value >= 1 && value <= 8) return value;
                    }
                }
                return 0;
            };

            let offset = 2;
            let width = 0, height = 0, orientation = 1;
            while (offset < len) {
                if (bytes[offset] !== 0xFF) { offset++; continue; }
                while (offset < len && bytes[offset] === 0xFF) offset++;
                if (offset >= len) break;
                const marker = bytes[offset++];
                if (marker === 0x00) continue;
                if (marker === 0xD8 || marker === 0x01 || (marker >= 0xD0 && marker <= 0xD7)) continue;
                if (marker === 0xD9 || marker === 0xDA) break;
                if (offset + 2 > len) return null;
                const segmentLength = (bytes[offset] << 8) | bytes[offset + 1];
                if (segmentLength < 2) return null;
                const segmentStart = offset + 2;
                const segmentEnd = offset + segmentLength;
                if (segmentEnd > len) return null;
                if (marker === 0xE1) {
                    const value = parseExifOrientation(segmentStart, segmentEnd);
                    if (value) orientation = value;
                } else if (marker >= 0xC0 && marker <= 0xCF &&
                    marker !== 0xC4 && marker !== 0xC8 && marker !== 0xCC) {
                    if (segmentLength < 7) return null;
                    height = (bytes[offset + 3] << 8) | bytes[offset + 4];
                    width = (bytes[offset + 5] << 8) | bytes[offset + 6];
                }
                offset = segmentEnd;
            }
            if (width > 0 && height > 0) {
                const rotated = orientation >= 5 && orientation <= 8;
                const displayWidth = rotated ? height : width;
                const displayHeight = rotated ? width : height;
                return { width: displayWidth, height: displayHeight };
            }
        }

        return null;
    }

    /**
     * 尝试只读文件头获取图片尺寸；失败或格式不支持时返回 null，由调用方回退 ImageBitmap。
     * @param {Blob} blob
     * @returns {Promise<{width: number, height: number} | null>}
     */
    async function readImageDimensionsFromBlobHeader(blob) {
        if (!(blob instanceof Blob) || blob.size < 10) return null;
        try {
            let bytes = new Uint8Array(await blob.slice(0, Math.min(blob.size, 32)).arrayBuffer());
            if (bytes[0] === 0xFF && bytes[1] === 0xD8) {
                bytes = new Uint8Array(await blob.slice(0, Math.min(blob.size, IMAGE_HEADER_SCAN_BYTES)).arrayBuffer());
            }
            return parseImageDimensionsFromHeader(bytes);
        } catch (_) {
            return null;
        }
    }

    // =============================================
    // 图片管理函数
    // =============================================

    /**
     * 存储错误统一处理，消除重复的 quota / 通用错误弹窗
     * @param {{ type: string; message: any; }} storageErr
     */
    function handleStorageError(storageErr) {
        if (storageErr.type === 'quota') {
            alert(t('alert.storageFull'));
        } else {
            alert(t('alert.storageFailed', { msg: storageErr.message }));
        }
    }

    /**
     * 【Phase 1】准备图片数据：读取文件、获取尺寸、存储原始备份
     * 纯异步工作，不涉及任何 DOM 操作，为批量渲染做准备
     * @param {File} file - 图片文件对象
     * @returns {Promise<AppImageData>} imageData 对象（含 id、尺寸、格式等）
     */
    async function prepareImageData(file) {
        // Windows 端由 Rust 在登记文件时分配图片 ID，保证会话记录与界面图片使用同一主键。
        const windowsEntry = /** @type {any} */ (file).__windowsFile;
        const id = windowsEntry && windowsEntry.imageId
            ? windowsEntry.imageId
            : Date.now().toString(36) + (_batchIdCounter++).toString(36) + Math.random().toString(36).substring(2);

        // Windows 端普通图片只登记原生路径引用；不读取/复制整张原图，也不写入浏览器缓存。
        if (/** @type {any} */ (file).__windowsFile && window.WindowsBridge) {
            return window.WindowsBridge.prepareImageReference(id, file);
        }

        let blob;
        let originalFormat = file.type.split('/')[1]?.toUpperCase() || 'UNKNOWN';
        // file.slice 得到同字节的纯 Blob（零拷贝），省掉一次 arrayBuffer 读取与全量拷贝；
        // 无 MIME 时退回读取路径，读取失败再依次兜底到 FileReader / ImageBitmap
        const canSlice = file instanceof Blob && !!file.type;
        try {
            if (canSlice) {
                blob = file.slice(0, file.size, file.type);
            } else {
                const buffer = await file.arrayBuffer();
                blob = new Blob([buffer], { type: file.type });
            }
        } catch (firstError) {
            logWarn(file.name, t('log.import.arrayBufferFailed', { msg: firstError.message || firstError }));
            try {
                // 回退到 FileReader
                /** @type {ArrayBuffer} */
                const buffer = await new Promise((resolve, reject) => {
                    const reader = new FileReader();
                    reader.onload = () => resolve(/** @type {ArrayBuffer} */ (reader.result));
                    reader.onerror = () => reject(reader.error);
                    reader.readAsArrayBuffer(file);
                });
                blob = new Blob([buffer], { type: file.type });
            } catch (secondError) {
                logWarn(file.name, t('log.import.fileReaderFailed', { msg: secondError.message || secondError }));
                // 最终回退：尝试直接使用 createImageBitmap 获取图像数据（绕过文件读取）
                // 彻底失败时由批量导入入口统一记录，避免同一错误重复入日志
                const bitmap = await createImageBitmap(file, { premultiplyAlpha: 'none' });
                // 将 ImageBitmap 绘制到 canvas 并导出为 PNG Blob
                const canvas = getCanvasFromPool(bitmap.width, bitmap.height);
                try {
                    drawBitmapToCanvas(canvas, bitmap);
                    blob = await canvasToBlobPromise(canvas, 'image/png');
                } finally {
                    bitmap.close();
                    releaseCanvasToPool(canvas);
                }
                originalFormat = 'PNG'; // 强制格式为 PNG
                logWarn(file.name, t('log.import.convertedToPng'));
            }
        }

        // 获取图片尺寸：优先只读文件头，避免导入大图时完整解码；未知格式/解析失败再回退
        let width, height;
        const headerDimensions = await readImageDimensionsFromBlobHeader(blob);
        if (headerDimensions) {
            width = headerDimensions.width;
            height = headerDimensions.height;
        } else {
            const bitmap = await createImageBitmap(blob, { premultiplyAlpha: 'none' });
            width = bitmap.width;
            height = bitmap.height;
            bitmap.close();
        }

        // 仅存储原始备份；current_ 采用懒写入，未处理过的图片读取时会回退 original_
        try {
            await storage.set(`original_${id}`, blob);
        } catch (storageErr) {
            handleStorageError(storageErr);
            throw storageErr;
        }

        return {
            id,
            name: file.name,
            originalName: file.name,
            scrambleLevel: 0,
            size: blob.size,
            width: width,
            height: height,
            format: originalFormat
        };
    }

    /**
     * 【Phase 2】批量提交图片数据到应用：一次性创建所有 DOM 容器
     * 使用 DocumentFragment 减少浏览器重排/重绘次数
     * @param {AppImageData[]} imageDataArray - prepareImageData 返回的 imageData 数组
     */
    function commitImageBatch(imageDataArray) {
        if (!imageDataArray || imageDataArray.length === 0) return;

        const imageList = document.getElementById('imageList');
        const fragment = document.createDocumentFragment();

        for (const imageData of imageDataArray) {
            // 加入数据数组
            images.push(imageData);

            // 使用工厂函数创建 DOM 元素（不单独追加）
            const item = createImageItem(imageData);
            fragment.appendChild(item);

            // 网格模式：注册到懒加载器
            if (currentViewMode === 'grid' && imageLazyLoader) {
                imageLazyLoader.observe(item, imageData);
            }

            // 后台预生成缩略图缓存
            schedulePrefetch(imageData);
        }

        // ===== 一次性插入所有容器，触发单次重排 =====
        imageList.appendChild(fragment);

        // ===== 统一更新 UI 状态（只执行一次） =====
        updateImageCounter();
        toggleEmptyState(false);

        if (!hasImportedFiles) {
            hasImportedFiles = true;
            const desc = document.getElementById('description-text');
            if (desc) desc.style.display = 'none';
        }

        // 导入后更新处理顺序（按图片尺寸排序）
        updateProcessOrder();
    }

    // =============================================
    // 整区拖拽支持 - 主内容区任意位置都可放置文件
    // =============================================

    const mainArea = document.getElementById('mainArea');
    let dragDepth = 0;

    const isFileDrag = (/** @type {DragEvent} */ e) => {
        return !!(e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files'));
    };

    const setDragging = (/** @type {boolean} */ on) => {
        dragDepth = 0;
        if (mainArea) mainArea.classList.toggle('is-drag-over', on);
    };

    if (mainArea) {
        mainArea.addEventListener('dragenter', (e) => {
            if (!isFileDrag(e)) return;
            e.preventDefault();
            dragDepth++;
            mainArea.classList.add('is-drag-over');
        });

        mainArea.addEventListener('dragleave', () => {
            dragDepth = Math.max(0, dragDepth - 1);
            if (dragDepth === 0) mainArea.classList.remove('is-drag-over');
        });

        mainArea.addEventListener('dragover', (e) => {
            if (!isFileDrag(e)) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = 'copy';
            mainArea.classList.add('is-drag-over');
        });
    }

    // 拖拽经过页面时始终阻止浏览器默认打开文件
    document.addEventListener('dragover', (e) => {
        if (!isFileDrag(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
    });

    // 拖出窗口时清理高亮
    document.addEventListener('dragleave', (e) => {
        if (e.relatedTarget === null) setDragging(false);
    });

    // 文件放置时：整页任意位置都可接收
    document.addEventListener('drop', (e) => {
        e.preventDefault();
        setDragging(false);

        const files = Array.from(e.dataTransfer.files);
        if (files.length > 0) {
            void handleFiles(files);
        }
    });

    /**
     * 处理文件添加
     * @param {File[]} files - 文件数组
     *
     * 处理通过拖拽或文件选择添加的图片文件
     */
    async function handleFiles(files) {
        // 入口加锁：防止快速连续拖拽/点击导致多个 handleFiles 并发执行，
        // images 数组和 DOM 操作交错可能引发重复添加、processOrder 冲突
        if (isProcessing) {
            showTempStatus(t('toast.busy'), 2000);
            return;
        }
        isProcessing = true;
        try {
        // ========== 第一趟：分离 ZIP / 预统计有效图片数量 ==========
        const validImages = [];   // 普通图片（已验证）
        const zipFiles = [];      // ZIP 文件（保持原有逻辑不变）
        let errorCount = 0;

        for (const file of files) {
            const isZip = file.type === 'application/zip' ||
                          file.name.toLowerCase().endsWith('.zip');
            if (isZip) {
                zipFiles.push(file);
                continue;
            }
            // 普通图片：先校验格式，统计有效数量
            if (!isValidImageFile(file)) {
                errorCount++;
                continue;
            }
            validImages.push(file);
        }

        const totalImages = validImages.length;
        const totalZips = zipFiles.length;


        // 展示预统计结果
        if (totalImages > 0 || totalZips > 0) {
            // 从许可证视图导入时自动返回图片库
            if (typeof hideLicenseView === 'function') hideLicenseView();
            const parts = [];
            if (totalImages > 0) parts.push(t('progress.partImages', { n: totalImages }));
            if (totalZips > 0) parts.push(t('progress.partZips', { n: totalZips }));
            batchStatusEl.innerHTML = '<div class="loading"></div> ' + t('progress.importing', { parts: parts.join(' + ') });
        } else if (errorCount > 0) {
            showTempStatus(t('toast.allUnsupported', { n: errorCount }), 3000);
            logWarn(t('log.import.label'), t('log.import.done', { added: 0, failed: errorCount }));
            return;
        } else {
            return;
        }

        // ========== 第二趟：批量导入 ==========
        let addedCount = 0;

        // 图片分支：有界并发准备所有图片数据，再批量渲染 DOM
        const regularImageDataBatch = [];
        const regularSlots = new Array(totalImages);
        const progressThrottle = createProgressThrottleState();
        let regularNext = 0;
        let regularCompleted = 0;
        const prepareRegular = async function() {
            while (true) {
                const index = regularNext++;
                if (index >= totalImages) return;
                try {
                    regularSlots[index] = await prepareImageData(validImages[index]);
                } catch (err) {
                    logError(validImages[index].name, t('log.common.addFailed', { msg: err.message || t('error.unknown') }));
                    errorCount++;
                }
                regularCompleted++;
                // 按时间节流更新进度，必要时让出宏任务供浏览器绘制。
                await updateProgressStatusThrottled(batchStatusEl, regularCompleted, totalImages, 'action.prepare', progressThrottle);
            }
        };
        const prepareWorkers = [];
        const prepareConcurrency = Math.min(4, totalImages);
        for (let i = 0; i < prepareConcurrency; i++) prepareWorkers.push(prepareRegular());
        await Promise.all(prepareWorkers);
        for (const data of regularSlots) {
            if (data) {
                regularImageDataBatch.push(data);
                addedCount++;
            }
        }
        // 批量渲染所有普通图片的 DOM 容器（单次重排）
        commitImageBatch(regularImageDataBatch);

        // ZIP 分支：每个压缩包内部已改为批量渲染（prepareImageData → commitImageBatch）
        for (const zipFile of zipFiles) {
            const result = await importZip(zipFile, { suppressAddedToast: true });
            addedCount += result.added;
            errorCount += result.errors.length;
        }

        // 全部导入完成后立即把进度条切换为曲线预热进度，并等待预热结束再释放导入锁。
        if (addedCount > 0 && typeof prewarmCurvesForImages === 'function') {
            const prewarmProgress = createProgressThrottleState();
            try {
                await prewarmCurvesForImages(images, function(completed, total) {
                    void updateProgressStatusThrottled(
                        batchStatusEl, completed, total, 'action.prewarm', prewarmProgress
                    );
                });
            } catch (_) {
                // 预热只是优化，失败不应阻塞导入完成提示。
            }
        }

        // ========== 结果汇总 ==========
        let message = '';
        if (addedCount > 0 && errorCount > 0) {
            message = ' ' + t('toast.addedPartial', { n: addedCount, m: errorCount });
        } else if (addedCount > 0) {
            message = ' ' + t('toast.added', { n: addedCount });
        } else if (errorCount > 0) {
            message = ' ' + t('toast.allRejected', { n: errorCount });
        }

        if (message) {
            showTempStatus(message, 3000);
        }
        if (addedCount > 0 || errorCount > 0) {
            const summary = t('log.import.done', { added: addedCount, failed: errorCount });
            const logImport = addedCount > 0 && errorCount === 0 ? logInfo : logWarn;
            logImport(t('log.import.label'), summary);
        }
        } finally {
            isProcessing = false;
        }
    }

    /**
     * 验证文件是否为图片
     * @param {File} file - 文件对象
     * @returns {boolean} 是否为有效的图片文件
     *
     * 检查文件的MIME类型和扩展名来确定是否为图片
     */
    function isValidImageFile(file) {
        if (VALID_MIME_TYPES.includes(file.type.toLowerCase())) return true;
        const fileName = file.name.toLowerCase();
        return VALID_EXTENSIONS.some(ext => fileName.endsWith('.' + ext));
    }
