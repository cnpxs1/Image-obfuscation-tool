// 图片混淆工具 — ZIP 导入导出（依赖 fflate）
// ==================== ZIP 文件处理功能 ====================

    /**
     * ZIP Worker 的运行时消息处理代码；fflate 源码由前导脚本提供（内联或 importScripts）。
     */
    const ZIP_WORKER_RUNTIME = `
        self.onmessage = function(e) {
            var data = e.data;
            try {
                var files = fflate.unzipSync(new Uint8Array(data.buffer), {
                    filter: function(info) {
                        var name = info.name;
                        if (name.slice(-1) === '/') return false;
                        var baseName = name.split('/').pop();
                        if (!baseName) return false;
                        var ext = name.split('.').pop().toLowerCase();
                        return data.validExtensions.indexOf(ext) !== -1;
                    }
                });
                var entries = [];
                var invalidNames = [];
                for (var name in files) {
                    if (!Object.prototype.hasOwnProperty.call(files, name)) continue;
                    var fileData = files[name];
                    var baseName = name.split('/').pop();
                    var ext = name.split('.').pop().toLowerCase();
                    if (!isValidImageBytes(fileData)) {
                        invalidNames.push(baseName);
                        continue;
                    }
                    var mime = data.mimeMap[ext] || 'application/octet-stream';
                    entries.push({
                        name: name,
                        baseName: baseName,
                        blob: new Blob([fileData], { type: mime })
                    });
                }
                self.postMessage({ entries: entries, invalidNames: invalidNames });
            } catch (err) {
                self.postMessage({ error: String((err && err.message) || err), code: 'ZIP_WORKER_DECOMPRESS' });
            }
        };
    `;

    /**
     * 构造 ZIP Worker 源码：单文件构建使用内联 fflate；多文件使用实际加载成功的 fflate URL。
     * @returns {string} 无法构造时返回空字符串
     */
    function buildZipWorkerSource() {
        if (typeof isValidImageBytes !== 'function') return '';
        const runtime = 'const isValidImageBytes = ' + isValidImageBytes.toString() + ';\n' + ZIP_WORKER_RUNTIME;
        const inlineScript = /** @type {HTMLScriptElement | null} */ (document.getElementById('fflate-inline'));
        if (inlineScript && inlineScript.textContent) {
            return inlineScript.textContent + '\n' + runtime;
        }
        const loadedUrl = window.fflateResources && window.fflateResources.loadedUrl;
        if (!loadedUrl || loadedUrl === 'inline') return '';
        try {
            const absoluteUrl = new URL(loadedUrl, location.href).href;
            return 'importScripts(' + JSON.stringify(absoluteUrl) + ');\n' + runtime;
        } catch (_) {
            return '';
        }
    }

    /**
     * 在专用 Worker 中解压 ZIP。
     * 注意：zipData 的 buffer 会被 Transferable 移交给 Worker，成功后主线程不能再读取它。
     * @param {Uint8Array} zipData
     * @returns {Promise<{entries: Array<{name: string, baseName: string, blob: Blob}>, invalidNames: string[]}>}
     */
    function unzipWithWorker(zipData) {
        return new Promise(function(resolve, reject) {
            if (!BrowserSupport.canTry('zip')) {
                const unavailable = /** @type {Error & { code?: string }} */ (new Error('zip worker unavailable'));
                unavailable.code = 'ZIP_WORKER_UNAVAILABLE';
                reject(unavailable);
                return;
            }
            const source = buildZipWorkerSource();
            if (!source) {
                const unavailable = /** @type {Error & { code?: string }} */ (new Error('zip worker source unavailable'));
                unavailable.code = 'ZIP_WORKER_UNAVAILABLE';
                reject(unavailable);
                return;
            }

            let url = '';
            let worker;
            try {
                url = URL.createObjectURL(new Blob([source], { type: 'application/javascript' }));
                worker = new Worker(url);
            } catch (error) {
                if (url) URL.revokeObjectURL(url);
                const unavailable = /** @type {Error & { code?: string }} */ (new Error('zip worker creation failed'));
                unavailable.code = 'ZIP_WORKER_UNAVAILABLE';
                reject(unavailable);
                return;
            }

            let settled = false;
            const cleanup = function() {
                if (worker) {
                    worker.terminate();
                    worker = null;
                }
                if (url) {
                    URL.revokeObjectURL(url);
                    url = '';
                }
            };
            const fail = function(/** @type {any} */ error, /** @type {string} */ code) {
                if (settled) return;
                settled = true;
                cleanup();
                const err = /** @type {Error & { code?: string }} */ (
                    error instanceof Error ? error : new Error(String(error))
                );
                err.code = code;
                reject(err);
            };

            worker.onmessage = function(e) {
                if (settled) return;
                const message = e.data || {};
                if (message.error) {
                    fail(new Error(message.error), message.code || 'ZIP_WORKER_FAILED');
                    return;
                }
                if (!Array.isArray(message.entries)) {
                    fail(new Error('invalid zip worker result'), 'ZIP_WORKER_FAILED');
                    return;
                }
                settled = true;
                cleanup();
                BrowserSupport.markAvailable('zip');
                resolve({
                    entries: message.entries,
                    invalidNames: Array.isArray(message.invalidNames) ? message.invalidNames : []
                });
            };
            worker.onerror = function(err) {
                fail(new Error((err && err.message) || 'zip worker failed'), 'ZIP_WORKER_FAILED');
            };
            worker.onmessageerror = function() {
                fail(new Error('zip worker message error'), 'ZIP_WORKER_FAILED');
            };
            try {
                worker.postMessage(
                    { buffer: zipData.buffer, validExtensions: VALID_EXTENSIONS, mimeMap: MIME_MAP },
                    [zipData.buffer]
                );
            } catch (error) {
                fail(error, 'ZIP_WORKER_FAILED');
            }
        });
    }

    /**
     * 预检 ZIP Worker：等 fflate 加载后，用极小的 stored ZIP 走一遍真实解压流程。
     * @returns {Promise<boolean>}
     */
    async function probeZipWorker() {
        if (typeof fflate === 'undefined') {
            try {
                await Promise.race([
                    window.fflateResources.promise,
                    new Promise((_, reject) => setTimeout(() => reject(new Error('fflate timeout')), 12000))
                ]);
            } catch (_) {
                return false;
            }
        }
        if (typeof fflate === 'undefined' || !BrowserSupport.canTry('zip')) return false;
        try {
            const probeBytes = new Uint8Array([137, 80, 78, 71]);
            const zip = fflate.zipSync({ 'worker-probe.png': [probeBytes, { level: 0 }] });
            const result = await unzipWithWorker(zip);
            return result.entries.length === 1 &&
                result.entries[0].baseName === 'worker-probe.png' &&
                result.entries[0].blob instanceof Blob &&
                result.entries[0].blob.size === probeBytes.length;
        } catch (_) {
            return false;
        }
    }
    BrowserSupport.registerProbe('zip', probeZipWorker);

    /**
     * 解压 ZIP 文件并添加其中的图片
     * @param {File} zipFile - ZIP 文件对象
     * @returns {Promise<{added: number, errors: Array}>}
     */
    async function importZip(zipFile) {
        if (typeof fflate === 'undefined') {
            try {
                // Promise.race 超时防护：防止 CDN 请求挂起导致 Promise 永久 pending
                await Promise.race([
                    window.fflateResources.promise,
                    new Promise((_, reject) => setTimeout(() => reject(new Error(t('log.msg.fflateTimeout', { sec: 12 }))), 12000))
                ]);
            } catch (e) {
                logError(zipFile.name, t('log.msg.fflateNotLoaded'));
                return { added: 0, errors: [{ name: zipFile.name, error: t('log.msg.fflateLoadError') }] };
            }
        }

        batchStatusEl.innerHTML = '<div class="loading"></div> ' + t('progress.parsingZip');

        try {
            let zipData = new Uint8Array(await zipFile.arrayBuffer());
            /** @type {{entries: Array<{name: string, baseName: string, blob: Blob}>, invalidNames: string[]} | null} */
            let workerResult = null;
            if (BrowserSupport.canTry('zip')) {
                try {
                    workerResult = await unzipWithWorker(zipData);
                } catch (workerError) {
                    if (workerError.code === 'ZIP_WORKER_UNAVAILABLE' || workerError.code === 'ZIP_WORKER_FAILED') {
                        BrowserSupport.disable('zip');
                    }
                    // Worker 可能已接管原 buffer，回退前重新从原 File 读取
                    zipData = new Uint8Array(await zipFile.arrayBuffer());
                }
            }

            // 第一趟：校验并收集有效图片条目；Worker 路径已完成解压、校验和 Blob 构造
            /** @type {Array<{file: File, baseName: string}>} */
            const entries = [];
            const errors = [];
            if (workerResult) {
                for (const baseName of workerResult.invalidNames) {
                    errors.push({ name: baseName, error: t('log.msg.invalidImageContent') });
                    logWarn(baseName, t('log.msg.extMismatch'));
                }
                for (const item of workerResult.entries) {
                    entries.push({
                        file: new File([item.blob], item.baseName, { type: item.blob.type }),
                        baseName: item.baseName
                    });
                }
                workerResult = null;
            } else {
                const unzipped = await new Promise((resolve, reject) =>
                    fflate.unzip(zipData, (/** @type {any} */ err, /** @type {Record<string, Uint8Array<ArrayBufferLike>> | PromiseLike<Record<string, Uint8Array<ArrayBufferLike>>>} */ data) => err ? reject(err) : resolve(data))
                );
                for (const [filename, fileData] of Object.entries(unzipped)) {
                    if (filename.endsWith('/')) continue;
                    const ext = filename.split('.').pop()?.toLowerCase();
                    if (!VALID_EXTENSIONS.includes(ext)) continue;
                    const baseName = filename.split('/').pop();
                    if (!baseName) continue;

                    if (!isValidImageBytes(fileData)) {
                        errors.push({ name: baseName, error: t('log.msg.invalidImageContent') });
                        logWarn(baseName, t('log.msg.extMismatch'));
                        continue;
                    }
                    const mime = MIME_MAP[ext] || 'application/octet-stream';
                    entries.push({
                        file: new File([/** @type {BlobPart} */ (fileData)], baseName, { type: mime }),
                        baseName: baseName
                    });
                }
            }

            if (entries.length === 0) {
                showTempStatus(t('zip.noImages'), 3000);
                return { added: 0, errors };
            }

            // 第二趟：有界并发准备数据，再批量渲染 DOM
            batchStatusEl.innerHTML = '<div class="loading"></div> ' + t('progress.addingZip', { n: entries.length });
            /** @type {Array<AppImageData | undefined>} */
            const batchSlots = new Array(entries.length);
            let nextEntry = 0;
            let completed = 0;
            const runPrepare = async function() {
                while (true) {
                    const index = nextEntry++;
                    if (index >= entries.length) return;
                    const entry = entries[index];
                    try {
                        batchSlots[index] = await prepareImageData(entry.file);
                    } catch (e) {
                        errors.push({ name: entry.baseName, error: e.message });
                        logError(entry.baseName, t('log.msg.zipAddFailed', { msg: e.message }));
                    }
                    entry.file = /** @type {any} */ (null);
                    completed++;
                    updateProgressStatus(batchStatusEl, completed, entries.length, 'action.add');
                }
            };
            const prepareWorkers = [];
            const prepareConcurrency = Math.min(4, entries.length);
            for (let i = 0; i < prepareConcurrency; i++) prepareWorkers.push(runPrepare());
            await Promise.all(prepareWorkers);
            const batch = /** @type {AppImageData[]} */ (batchSlots.filter(Boolean));
            commitImageBatch(batch);

            showTempStatus(t('zip.added', { n: batch.length, extra: errors.length ? t('zip.addedFailedPart', { n: errors.length }) : '' }), 3000);
            return { added: batch.length, errors };

        } catch (error) {
            showTempStatus(t('zip.extractFailed', { msg: error.message }), 3000);
            logError(zipFile.name, t('log.msg.zipExtractFailed', { msg: error.message }));
            return { added: 0, errors: [{ name: zipFile.name, error: error.message }] };
        }
    }

    /**
     * 打包下载选中的图片为 ZIP 文件（流式压缩，逐张处理避免内存堆积）
     * @param {string} format - 保存格式：'png'|'jpg'|'bmp'|'webp'
     * @returns {Promise<void>}
     */
    async function saveImagesAsZip(format) {
        if (typeof fflate === 'undefined') {
            logError(t('log.category.fflate'), t('log.msg.zipPackUnavailable'));
            showTempStatus(t('zip.packUnavailable'), 3000);
            return;
        }

        const targetIds = guardEmptySelection();
        if (!targetIds) return;


        batchStatusEl.innerHTML = '<div class="loading"></div> ' + t('progress.preparingZip', { n: targetIds.length });

        const targetFormat = format.toLowerCase();
        const webpSupported = targetFormat === 'webp' ? await isWebPSupported() : false;

        // 流式 ZIP：数据通过 ZipDeflate 逐张推入，不在内存中保留所有图片原始数据
        const zipChunks = [];
        let streamError = null;
        const zip = new fflate.Zip((/** @type {any} */ err, /** @type {any} */ data) => {
            if (err) { streamError = err; return; }
            zipChunks.push(data);
        });

        let successCount = 0;
        let failureCount = 0;

        const usedNames = new Set();

        for (let i = 0; i < targetIds.length; i++) {
            const imageId = targetIds[i];
            const imageData = images.find(item => item.id === imageId);
            if (!imageData) {
                failureCount++;
                continue;
            }

            try {
                let blob = await storage.get(`current_${imageData.id}`);
                if (!blob) {
                    failureCount++;
                    logError(imageData.name, t('error.dataMissing'));
                    continue;
                }

                if (targetFormat === 'webp' && !webpSupported) {
                    failureCount++;
                    logError(imageData.name, t('error.webpUnsupported'));
                    continue;
                }

                const outputBlob = await convertImageBlob(blob, targetFormat);
                blob = null;

                const ext = getOutputExtension(targetFormat);
                const statusSuffix = getStatusInfo(imageData.scrambleLevel).suffix;
                let fileName = `${imageData.name.replace(/\.[^/.]+$/, '').replace(/[\\/:*?"<>|]/g, '_')}_${statusSuffix}.${ext}`;
                // 同名冲突检测：同一 ZIP 内不允许重复文件名，重名时追加 (2)、(3)…
                if (usedNames.has(fileName)) {
                    let counter = 2;
                    const baseName = fileName.slice(0, -(ext.length + 1));
                    while (usedNames.has(`${baseName}_${counter}.${ext}`)) { counter++; }
                    fileName = `${baseName}_${counter}.${ext}`;
                }
                usedNames.add(fileName);

                const arrayBuffer = await outputBlob.arrayBuffer();
                const fileData = new Uint8Array(arrayBuffer);

                // 大文件用 AsyncZipDeflate（Web Worker，不阻塞主线程），小文件用 ZipDeflate
                if (fileData.length >= 160000) {
                    await new Promise((resolve, reject) => {
                        const entry = new fflate.AsyncZipDeflate(fileName, { level: 1 });
                        zip.add(entry);
                        const zipOndata = entry.ondata;
                        entry.ondata = function(/** @type {any} */ err, /** @type {any} */ chunk, /** @type {any} */ final_) {
                            if (!zipOndata) {
                                reject(new Error(t('log.msg.fflateInternalError')));
                                return;
                            }
                            zipOndata.call(this, err, chunk, final_);
                            if (err) reject(err);
                            else if (final_) resolve();
                        };
                        entry.push(fileData, true);
                    });
                } else {
                    const entry = new fflate.ZipDeflate(fileName, { level: 1 });
                    zip.add(entry);
                    entry.push(fileData, true);
                }

                successCount++;

                // 每 5 张更新一次进度（压缩数据保留在 zipChunks 中）
                if ((i + 1) % 5 === 0 || i === targetIds.length - 1) {
                    updateProgressStatus(batchStatusEl, i + 1, targetIds.length, 'action.compress');
                }

            } catch (error) {
                failureCount++;
                logError(imageData.name, t('log.msg.zipPackFailed', { msg: error.message || t('error.unknown') }));
            }

            // 流错误不可恢复，立即终止循环
            if (streamError) break;
        }

        if (streamError) {
            showTempStatus(t('zip.streamError'), 3000);
            return;
        }

        if (successCount === 0) {
            showTempStatus(t('zip.noImagesToPack'), 3000);
            return;
        }

        batchStatusEl.innerHTML = '<div class="loading"></div> ' + t('progress.finishingZip');
        await new Promise(resolve => setTimeout(resolve, 10));

        try {
            // 结束 ZIP 流（写入中央目录）
            zip.end();

            // 合并所有压缩块
            const totalLength = zipChunks.reduce((sum, c) => sum + c.length, 0);
            const zipData = new Uint8Array(totalLength);
            let offset = 0;
            for (const chunk of zipChunks) {
                zipData.set(chunk, offset);
                offset += chunk.length;
            }
            zipChunks.length = 0;

            const zipBlob = new Blob([zipData], { type: 'application/zip' });
            const timestamp = new Date().toISOString().slice(0, 19).replace(/:/g, '-');
            downloadBlob(zipBlob, t('zip.fileNamePrefix') + '_' + timestamp + '.zip');

            showTempStatus(t('zip.packDone', { n: successCount, extra: failureCount ? t('zip.packFailedPart', { n: failureCount }) : '' }), 3000);

        } catch (error) {
            showTempStatus(t('zip.createFailed', { msg: error.message }), 3000);
            logError(t('log.category.zipPack'), t('log.msg.zipCreateFailed', { msg: error.message }));
        }
    }
