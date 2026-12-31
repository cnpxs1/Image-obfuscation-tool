// 图片混淆工具 — ZIP 导入导出（依赖 fflate）
// ==================== ZIP 文件处理功能 ====================

    /**
     * ZIP Worker 的运行时消息处理代码；fflate 源码由前导脚本提供（内联或 importScripts）。
     */
    const ZIP_WORKER_RUNTIME = `
        self.onmessage = async function(e) {
            var data = e.data;
            try {
                var buffer = await data.file.arrayBuffer();
                var files = fflate.unzipSync(new Uint8Array(buffer), {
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
     * 并行解压 Worker 的运行时：按中央目录指定的局部头偏移读取单个条目并解压。
     */
    const ZIP_ENTRY_WORKER_RUNTIME = `
        async function inflateZipEntry(compressed, size) {
            if (typeof DecompressionStream === 'function') {
                try {
                    var stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
                    var inflated = new Uint8Array(await new Response(stream).arrayBuffer());
                    if (inflated.byteLength === size) return inflated;
                } catch (_) { /* 原生解压不可用或失败时回退 fflate */ }
            }
            return fflate.inflateSync(compressed, { out: new Uint8Array(size) });
        }

        self.onmessage = async function(e) {
            var data = e.data;
            try {
                var entries = [];
                var invalid = [];
                for (var i = 0; i < data.entries.length; i++) {
                    var item = data.entries[i];
                    var headerBuf = await data.file.slice(item.localOffset, item.localOffset + 30).arrayBuffer();
                    if (headerBuf.byteLength !== 30) throw new Error('invalid local file header');
                    var header = new DataView(headerBuf);
                    if (header.getUint32(0, true) !== 0x04034b50) throw new Error('invalid local file header');
                    var dataOffset = item.localOffset + 30 + header.getUint16(26, true) + header.getUint16(28, true);
                    var compressed = new Uint8Array(await data.file.slice(dataOffset, dataOffset + item.compressedSize).arrayBuffer());
                    var output;
                    if (item.method === 0) {
                        output = compressed;
                    } else if (item.method === 8) {
                        output = await inflateZipEntry(compressed, item.uncompressedSize);
                    } else {
                        throw new Error('unsupported compression method');
                    }
                    if (output.byteLength !== item.uncompressedSize) throw new Error('uncompressed size mismatch');
                    if (!isValidImageBytes(output)) {
                        invalid.push({ index: item.index, baseName: item.baseName });
                        continue;
                    }
                    entries.push({
                        index: item.index,
                        name: item.name,
                        baseName: item.baseName,
                        blob: new Blob([output], { type: item.mime })
                    });
                }
                self.postMessage({ entries: entries, invalid: invalid });
            } catch (err) {
                self.postMessage({ error: String((err && err.message) || err), code: 'ZIP_WORKER_DECOMPRESS' });
            }
        };
    `;

    /**
     * 构造 ZIP Worker 源码：单文件构建使用内联 fflate；多文件使用实际加载成功的 fflate URL。
     * @param {string} [runtimeSource] - 要注入的 Worker 运行时；默认整包解压运行时
     * @returns {string} 无法构造时返回空字符串
     */
    function buildZipWorkerSource(runtimeSource) {
        if (typeof isValidImageBytes !== 'function') return '';
        const runtime = 'const isValidImageBytes = ' + isValidImageBytes.toString() + ';\n' +
            (runtimeSource || ZIP_WORKER_RUNTIME);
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
     * 创建 ZIP Worker 任务的结算控制器。
     * 单 Worker 与并行 Worker 共用同一套防重入、清理与 reject 行为。
     * @param {() => void} cleanup
     * @param {(reason?: any) => void} reject
     * @returns {{ fail: (error: any, code: string) => void, isSettled: () => boolean, finish: () => boolean }}
     */
    function createZipWorkerTask(cleanup, reject) {
        let settled = false;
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
        return {
            fail: fail,
            isSettled: function() { return settled; },
            finish: function() {
                if (settled) return false;
                settled = true;
                cleanup();
                return true;
            }
        };
    }

    /**
     * 为 ZIP Worker 绑定统一的错误事件处理。
     * @param {Worker} worker
     * @param {(error: any, code: string) => void} fail
     */
    function attachZipWorkerErrorHandlers(worker, fail) {
        worker.onerror = function(err) {
            fail(new Error((err && err.message) || 'zip worker failed'), 'ZIP_WORKER_FAILED');
        };
        worker.onmessageerror = function() {
            fail(new Error('zip worker message error'), 'ZIP_WORKER_FAILED');
        };
    }

    /**
     * 在专用 Worker 中解压 ZIP。
     * 主线程只传 File/Blob 句柄（结构化克隆成本很低），由 Worker 自己读取字节。
     * @param {Blob} zipFile
     * @returns {Promise<{entries: Array<{name: string, baseName: string, blob: Blob}>, invalidNames: string[]}>}
     */
    function unzipWithWorker(zipFile) {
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
            const task = createZipWorkerTask(cleanup, reject);

            worker.onmessage = function(e) {
                if (task.isSettled()) return;
                const message = e.data || {};
                if (message.error) {
                    task.fail(new Error(message.error), message.code || 'ZIP_WORKER_FAILED');
                    return;
                }
                if (!Array.isArray(message.entries)) {
                    task.fail(new Error('invalid zip worker result'), 'ZIP_WORKER_FAILED');
                    return;
                }
                if (!task.finish()) return;
                BrowserSupport.markAvailable('zip');
                resolve({
                    entries: message.entries,
                    invalidNames: Array.isArray(message.invalidNames) ? message.invalidNames : []
                });
            };
            attachZipWorkerErrorHandlers(worker, task.fail);
            try {
                worker.postMessage(
                    { file: zipFile, validExtensions: VALID_EXTENSIONS, mimeMap: MIME_MAP }
                );
            } catch (error) {
                task.fail(error, 'ZIP_WORKER_FAILED');
            }
        });
    }

    /**
     * 读取 ZIP 中央目录中的图片条目，为多 Worker 并行解压准备元数据。
     * 遇到 ZIP64、重名条目、加密条目或非预期结构时返回 null，交给单 Worker 路径处理。
     * @param {Blob} zipFile
     * @returns {Promise<Array<{name: string, baseName: string, ext: string, mime: string, method: number, compressedSize: number, uncompressedSize: number, localOffset: number, index: number}> | null>}
     */
    async function readZipDirectoryForParallel(zipFile) {
        try {
            if (zipFile.size < 22) return null;
            const tailLength = Math.min(zipFile.size, 65558);
            const tail = new Uint8Array(await zipFile.slice(zipFile.size - tailLength).arrayBuffer());
            let eocd = -1;
            for (let i = tail.length - 22; i >= 0; i--) {
                if (tail[i] === 0x50 && tail[i + 1] === 0x4b && tail[i + 2] === 0x05 && tail[i + 3] === 0x06) {
                    eocd = i;
                    break;
                }
            }
            if (eocd < 0) return null;

            const tailView = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
            const total = tailView.getUint16(eocd + 10, true);
            const cdSize = tailView.getUint32(eocd + 12, true);
            const cdOffset = tailView.getUint32(eocd + 16, true);
            if (total === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) return null;
            if (cdSize === 0 || cdOffset + cdSize > zipFile.size) return null;

            const cd = new Uint8Array(await zipFile.slice(cdOffset, cdOffset + cdSize).arrayBuffer());
            if (cd.byteLength !== cdSize) return null;
            const view = new DataView(cd.buffer, cd.byteOffset, cd.byteLength);
            const decoder = new TextDecoder();
            const seen = Object.create(null);
            const entries = [];
            let pos = 0;
            for (let i = 0; i < total; i++) {
                if (pos + 46 > cdSize || view.getUint32(pos, true) !== 0x02014b50) return null;
                const flags = view.getUint16(pos + 8, true);
                const method = view.getUint16(pos + 10, true);
                const compressedSize = view.getUint32(pos + 20, true);
                const uncompressedSize = view.getUint32(pos + 24, true);
                const nameLength = view.getUint16(pos + 28, true);
                const extraLength = view.getUint16(pos + 30, true);
                const commentLength = view.getUint16(pos + 32, true);
                const localOffset = view.getUint32(pos + 42, true);
                if (flags % 2 === 1) return null; // bit 0：加密条目
                if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localOffset === 0xffffffff) return null;
                const end = pos + 46 + nameLength + extraLength + commentLength;
                if (end > cdSize) return null;

                const nameBytes = cd.subarray(pos + 46, pos + 46 + nameLength);
                let filename;
                if (Math.floor(flags / 0x800) % 2 === 1) { // bit 11：UTF-8 文件名
                    filename = decoder.decode(nameBytes);
                } else {
                    // 与 fflate 的非 UTF-8 文件名处理保持一致：按字节还原 Latin-1 字符串
                    filename = '';
                    for (let k = 0; k < nameBytes.length; k++) filename += String.fromCharCode(nameBytes[k]);
                }
                if (Object.prototype.hasOwnProperty.call(seen, filename)) return null;
                seen[filename] = true;

                if (!filename.endsWith('/')) {
                    const ext = filename.split('.').pop()?.toLowerCase() || '';
                    if (VALID_EXTENSIONS.includes(ext)) {
                        const baseName = filename.split('/').pop();
                        if (baseName) {
                            if ((method !== 0 && method !== 8) ||
                                localOffset + 30 + compressedSize > zipFile.size) return null;
                            entries.push({
                                name: filename,
                                baseName: baseName,
                                ext: ext,
                                mime: MIME_MAP[ext] || 'application/octet-stream',
                                method: method,
                                compressedSize: compressedSize,
                                uncompressedSize: uncompressedSize,
                                localOffset: localOffset,
                                index: entries.length
                            });
                        }
                    }
                }
                pos = end;
            }
            return entries;
        } catch (_) {
            return null;
        }
    }

    /**
     * 用多个 ZIP Worker 并行解压条目。按未压缩大小做贪心负载均衡，结果按原条目顺序合并。
     * @param {Blob} zipFile
     * @param {Array<{name: string, baseName: string, ext: string, mime: string, method: number, compressedSize: number, uncompressedSize: number, localOffset: number, index: number}>} entries
     * @returns {Promise<{entries: Array<{name: string, baseName: string, blob: Blob}>, invalidNames: string[]}>}
     */
    function unzipEntriesWithWorkers(zipFile, entries) {
        return new Promise(function(resolve, reject) {
            const workerCount = Math.min(4, navigator.hardwareConcurrency || 2, entries.length);
            if (workerCount < 2) {
                const error = /** @type {Error & { code?: string }} */ (new Error('parallel zip workers unavailable'));
                error.code = 'ZIP_PARALLEL_UNAVAILABLE';
                reject(error);
                return;
            }
            const source = buildZipWorkerSource(ZIP_ENTRY_WORKER_RUNTIME);
            if (!source) {
                const error = /** @type {Error & { code?: string }} */ (new Error('zip worker source unavailable'));
                error.code = 'ZIP_WORKER_UNAVAILABLE';
                reject(error);
                return;
            }

            const groups = Array.from({ length: workerCount }, function() { return []; });
            const loads = new Array(workerCount).fill(0);
            const sorted = entries.slice().sort(function(a, b) { return b.uncompressedSize - a.uncompressedSize; });
            for (const entry of sorted) {
                let target = 0;
                for (let i = 1; i < workerCount; i++) {
                    if (loads[i] < loads[target]) target = i;
                }
                groups[target].push(entry);
                loads[target] += entry.uncompressedSize;
            }

            let url = '';
            const workers = [];
            const cleanup = function() {
                for (let i = 0; i < workers.length; i++) {
                    try { workers[i].terminate(); } catch (_) { /* 忽略清理失败 */ }
                }
                if (url) {
                    URL.revokeObjectURL(url);
                    url = '';
                }
            };
            const task = createZipWorkerTask(cleanup, reject);
            try {
                url = URL.createObjectURL(new Blob([source], { type: 'application/javascript' }));
                for (let i = 0; i < workerCount; i++) workers.push(new Worker(url));
            } catch (error) {
                cleanup();
                const unavailable = /** @type {Error & { code?: string }} */ (new Error('parallel zip worker creation failed'));
                unavailable.code = 'ZIP_WORKER_UNAVAILABLE';
                reject(unavailable);
                return;
            }

            const valid = new Array(entries.length).fill(null);
            const invalid = new Array(entries.length).fill(null);
            let remaining = workerCount;
            const handleMessage = function(/** @type {MessageEvent} */ e) {
                if (task.isSettled()) return;
                const message = /** @type {Record<string, any>} */ (e.data || {});
                if (message.error) {
                    task.fail(new Error(message.error), message.code || 'ZIP_WORKER_DECOMPRESS');
                    return;
                }
                if (!Array.isArray(message.entries) || !Array.isArray(message.invalid)) {
                    task.fail(new Error('invalid zip worker result'), 'ZIP_WORKER_FAILED');
                    return;
                }
                for (let i = 0; i < message.entries.length; i++) {
                    const item = message.entries[i];
                    if (!item || typeof item.index !== 'number' || item.index < 0 || item.index >= entries.length) {
                        task.fail(new Error('invalid zip worker entry'), 'ZIP_WORKER_FAILED');
                        return;
                    }
                    valid[item.index] = item;
                }
                for (let i = 0; i < message.invalid.length; i++) {
                    const item = message.invalid[i];
                    if (!item || typeof item.index !== 'number' || item.index < 0 || item.index >= entries.length) {
                        task.fail(new Error('invalid zip worker result'), 'ZIP_WORKER_FAILED');
                        return;
                    }
                    invalid[item.index] = item.baseName;
                }
                remaining--;
                if (remaining > 0) return;
                if (!task.finish()) return;
                const mergedEntries = [];
                const invalidNames = [];
                for (let i = 0; i < entries.length; i++) {
                    if (invalid[i] !== null) invalidNames.push(invalid[i]);
                    if (valid[i]) {
                        mergedEntries.push({
                            name: valid[i].name,
                            baseName: valid[i].baseName,
                            blob: valid[i].blob
                        });
                    }
                }
                resolve({ entries: mergedEntries, invalidNames: invalidNames });
            };
            for (let i = 0; i < workerCount; i++) {
                const worker = workers[i];
                worker.onmessage = handleMessage;
                attachZipWorkerErrorHandlers(worker, task.fail);
                try {
                    worker.postMessage({ file: zipFile, entries: groups[i] });
                } catch (error) {
                    task.fail(error, 'ZIP_WORKER_FAILED');
                    return;
                }
            }
        });
    }

    /**
     * ZIP 解压入口：足够大的 ZIP 尝试中央目录解析 + 多 Worker 条目并行；否则单 Worker；
     * 并行失败时回退单 Worker，单 Worker 失败再交给 importZip 的主线程回退。
     * @param {Blob} zipFile
     * @returns {Promise<{entries: Array<{name: string, baseName: string, blob: Blob}>, invalidNames: string[]}>}
     */
    async function unzipImagesWithWorkers(zipFile) {
        if (!BrowserSupport.canTry('zip')) {
            const error = /** @type {Error & { code?: string }} */ (new Error('zip worker unavailable'));
            error.code = 'ZIP_WORKER_UNAVAILABLE';
            throw error;
        }
        try {
            const directory = await readZipDirectoryForParallel(zipFile);
            if (directory && directory.length >= 4) {
                let totalBytes = 0;
                for (let i = 0; i < directory.length; i++) totalBytes += directory[i].uncompressedSize;
                if (totalBytes >= 8 * 1024 * 1024 && (navigator.hardwareConcurrency || 2) >= 2) {
                    const result = await unzipEntriesWithWorkers(zipFile, directory);
                    BrowserSupport.markAvailable('zip');
                    return result;
                }
            }
        } catch (_) {
            // 中央目录不适用或并行失败：统一回退单 Worker 路径
        }
        return unzipWithWorker(zipFile);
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
            const result = await unzipImagesWithWorkers(new Blob([/** @type {BlobPart} */ (zip)], { type: 'application/zip' }));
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
     * @param {{ suppressAddedToast?: boolean }} [options] - 批量导入时由调用方统一显示结果
     * @returns {Promise<{added: number, errors: Array}>}
     */
    async function importZip(zipFile, options = {}) {
        if (typeof fflate === 'undefined') {
            try {
                // Promise.race 超时防护：防止 CDN 请求挂起导致 Promise 永久 pending
                await Promise.race([
                    window.fflateResources.promise,
                    new Promise((_, reject) => setTimeout(() => reject(new Error(t('log.zip.timeout', { sec: 12 }))), 12000))
                ]);
            } catch (e) {
                const message = t('log.zip.notLoaded', { name: zipFile.name });
                logError(t('log.zip.label'), message);
                return { added: 0, errors: [{ name: zipFile.name, error: message }] };
            }
        }

        batchStatusEl.innerHTML = '<div class="loading"></div> ' + t('progress.parsingZip');

        try {
            /** @type {{entries: Array<{name: string, baseName: string, blob: Blob}>, invalidNames: string[]} | null} */
            let workerResult = null;
            if (BrowserSupport.canTry('zip')) {
                try {
                    workerResult = await unzipImagesWithWorkers(zipFile);
                } catch (workerError) {
                    if (workerError.code === 'ZIP_WORKER_UNAVAILABLE' || workerError.code === 'ZIP_WORKER_FAILED') {
                        BrowserSupport.disable('zip');
                        logWarn(zipFile.name, t('log.import.workerFallback', { msg: workerError.message || workerError.code || t('error.unknown') }));
                    }
                }
            }

            // 第一趟：校验并收集有效图片条目；Worker 路径已完成解压、校验和 Blob 构造
            /** @type {Array<{file: File, baseName: string}>} */
            const entries = [];
            const errors = [];
            let invalidCount = 0;
            if (workerResult) {
                for (const baseName of workerResult.invalidNames) {
                    errors.push({ name: baseName, error: t('log.import.invalidImageContent') });
                    invalidCount++;
                }
                for (const item of workerResult.entries) {
                    entries.push({
                        file: new File([item.blob], item.baseName, { type: item.blob.type }),
                        baseName: item.baseName
                    });
                }
                workerResult = null;
            } else {
                const zipData = new Uint8Array(await zipFile.arrayBuffer());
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
                        errors.push({ name: baseName, error: t('log.import.invalidImageContent') });
                        invalidCount++;
                        continue;
                    }
                    const mime = MIME_MAP[ext] || 'application/octet-stream';
                    entries.push({
                        file: new File([/** @type {BlobPart} */ (fileData)], baseName, { type: mime }),
                        baseName: baseName
                    });
                }
            }

            if (invalidCount > 0) {
                logWarn(zipFile.name, t('log.import.invalidEntriesSkipped', { n: invalidCount }));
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
                        logError(entry.baseName, t('log.common.addFailed', { msg: e.message }));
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

            if (!options.suppressAddedToast) {
                showTempStatus(t('zip.added', { n: batch.length, extra: errors.length ? t('zip.addedFailedPart', { n: errors.length }) : '' }), 3000);
            }
            return { added: batch.length, errors };

        } catch (error) {
            showTempStatus(t('zip.extractFailed', { msg: error.message }), 3000);
            logError(zipFile.name, t('log.import.extractFailed', { msg: error.message }));
            return { added: 0, errors: [{ name: zipFile.name, error: error.message }] };
        }
    }

    /**
     * 打包下载选中的图片为 ZIP 文件（流式写入；已压缩格式直接 stored，BMP 走 deflate）
     * @param {string} format - 保存格式：'png'|'jpg'|'bmp'|'webp'
     * @returns {Promise<void>}
     */
    async function saveImagesAsZip(format) {
        if (typeof fflate === 'undefined') {
            logError(t('log.zip.label'), t('log.zip.unavailable'));
            showTempStatus(t('zip.packUnavailable'), 3000);
            return;
        }

        const targetIds = guardEmptySelection();
        if (!targetIds) return;


        batchStatusEl.innerHTML = '<div class="loading"></div> ' + t('progress.preparingZip', { n: targetIds.length });

        const targetFormat = format.toLowerCase();
        const webpSupported = targetFormat === 'webp' ? await isWebPSupported() : false;

        // 流式 ZIP：数据经 ZipDeflate / ZipPassThrough 推入，不在内存中保留所有图片原始数据
        const zipChunks = [];
        let streamError = null;
        /** @type {() => void} */
        let notifyStreamError = function() {};
        // 任一压缩流出错时 fflate 会终止其他 Worker，等待中的 Promise 可能永远不返回；
        // 用该信号中断槽位等待和收尾等待，避免导出 Promise 悬挂。
        const streamErrorSignal = new Promise(function(resolve) {
            notifyStreamError = function() { resolve(); };
        });
        const zip = new fflate.Zip((/** @type {any} */ err, /** @type {any} */ data) => {
            if (err) {
                streamError = err;
                notifyStreamError();
                return;
            }
            zipChunks.push(data);
        });

        let successCount = 0;
        let failureCount = 0;

        const usedNames = new Set();
        const hardwareConcurrency = navigator.hardwareConcurrency || 2;
        // PNG/JPG/WebP 本身已是压缩格式，ZIP 再 deflate 收益很小（实测约 0.2%）却耗时数倍，
        // 因此直接 stored 写入；BMP 可大幅压缩，仍走 deflate，并限制并发控制内存。
        const storeWithoutDeflate = targetFormat === 'png' || targetFormat === 'jpg' ||
            targetFormat === 'jpeg' || targetFormat === 'webp';
        const maxWorkers = targetFormat === 'bmp' ? 2 : 4;
        const compressionConcurrency = Math.min(maxWorkers, Math.max(1, Math.floor(hardwareConcurrency / 2)));
        let processedCount = 0;

        /**
         * 将条目推入 ZIP 流，并返回其压缩完成 Promise。
         * 已是压缩格式的图片直接 ZipPassThrough（stored）；BMP 用 ZipDeflate，
         * 大文件走独立 Worker。
         * @param {string} fileName
         * @param {Uint8Array} fileData
         * @returns {Promise<void>}
         */
        const addZipEntry = function(fileName, fileData) {
            if (storeWithoutDeflate) {
                const entry = new fflate.ZipPassThrough(fileName);
                zip.add(entry);
                entry.push(fileData, true);
                return Promise.resolve();
            }
            if (fileData.length >= 160000) {
                return new Promise((resolve, reject) => {
                    const entry = new fflate.AsyncZipDeflate(fileName, { level: 1 });
                    zip.add(entry);
                    const zipOndata = entry.ondata;
                    entry.ondata = function(/** @type {any} */ err, /** @type {any} */ chunk, /** @type {any} */ final_) {
                        if (!zipOndata) {
                            reject(new Error(t('log.zip.internalError')));
                            return;
                        }
                        zipOndata.call(this, err, chunk, final_);
                        if (err) reject(err);
                        else if (final_) resolve();
                    };
                    entry.push(fileData, true);
                });
            }
            const entry = new fflate.ZipDeflate(fileName, { level: 1 });
            zip.add(entry);
            entry.push(fileData, true);
            return Promise.resolve();
        };

        // 滚动窗口：任一压缩完成就释放槽位并继续准备下一张，避免整批等待最慢条目；
        // Zip 自身会按添加顺序排队输出，因此并行压缩不会打乱条目顺序。
        /** @type {Set<Promise<void>>} */
        const activeCompressions = new Set();
        for (let i = 0; i < targetIds.length; i++) {
            while (activeCompressions.size >= compressionConcurrency && !streamError) {
                await Promise.race([Promise.race(activeCompressions), streamErrorSignal]);
            }
            if (streamError) break;

            processedCount++;
            // 每 5 张更新一次进度（准备下一张前即可反馈）
            if (processedCount % 5 === 0 || processedCount === targetIds.length) {
                updateProgressStatus(batchStatusEl, processedCount, targetIds.length, 'action.compress');
            }
            const imageId = targetIds[i];
            const imageData = images.find(item => item.id === imageId);
            if (!imageData) {
                failureCount++;
                continue;
            }

            try {
                let blob = await storage.getCurrent(imageData.id);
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
                /** @type {Promise<void>} */
                let tracked;
                tracked = addZipEntry(fileName, fileData).then(
                    function() { successCount++; },
                    function(error) {
                        failureCount++;
                        logError(imageData.name, t('log.zip.failed', { msg: (error && error.message) || t('error.unknown') }));
                    }
                ).finally(function() { activeCompressions.delete(tracked); });
                activeCompressions.add(tracked);
            } catch (error) {
                failureCount++;
                logError(imageData.name, t('log.zip.failed', { msg: error.message || t('error.unknown') }));
            }

        }

        if (streamError) {
            try { zip.terminate(); } catch (_) { /* 忽略清理失败 */ }
        } else {
            // 等待仍在压缩的条目全部完成后再写中央目录
            await Promise.race([Promise.all(activeCompressions), streamErrorSignal]);
            if (streamError) {
                try { zip.terminate(); } catch (_) { /* 忽略清理失败 */ }
            }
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

            // 直接用压缩块构造 Blob，避免再分配并复制一整份 650MB 级缓冲
            const zipBlob = new Blob(zipChunks, { type: 'application/zip' });
            zipChunks.length = 0;
            const timestamp = new Date().toISOString().slice(0, 19).replace(/:/g, '-');
            const saved = await downloadBlob(zipBlob, t('zip.fileNamePrefix') + '_' + timestamp + '.zip');
            if (!saved) {
                batchStatusEl.innerHTML = '';
                return;
            }

            showTempStatus(t('zip.packDone', { n: successCount, extra: failureCount ? t('zip.packFailedPart', { n: failureCount }) : '' }), 3000);

        } catch (error) {
            showTempStatus(t('zip.createFailed', { msg: error.message }), 3000);
            logError(t('log.zip.label'), t('log.zip.createFailed', { msg: error.message }));
        }
    }
