// 图片混淆工具 — 统一存储抽象层 (Cache API 优先 → IndexedDB 回退)
// =============================================
// 统一存储抽象层 (StorageAdapter)
// =============================================

    /**
     * 根据用户偏好与当前环境选择存储后端
     * - Auto: 优先 Cache API，不可用时降级 IndexedDB
     * - Cache API / IndexedDB: 按用户指定，不可用时自动切换
     */
    class StorageAdapter {
        constructor() {
            this.backend = null;
            this.dbName = 'ImageObfuscationDB';
            this.storeName = 'imageBlobs';
            this.db = null;
            this.cacheName = 'image-obfuscation-cache-v1';
            /** @type {'auto'|'cache-api'|'indexeddb'|'native'} 用户偏好的后端 */
            this.preference = 'auto';
            /** @type {string} 实际使用的后端名称 */
            this.activeBackend = '';
            /** 桌面端由原生会话文件层接管，不接触 Cache API / IndexedDB */
            this.native = !!(window.DesktopBridge && window.DesktopBridge.isDesktop);
            /** @type {Map<string, string>} 当前应用会话内已知的键与 MIME 类型 */
            this.nativeTypes = new Map();
            /**
             * 桌面端派生图片的内存缓存：current_ / thumb_ 先写这里，
             * 再由后台按最新版本写回 .cache，避免在批处理关键路径上反复整图 IPC。
             * @type {Map<string, { blob: Blob, bytes: number, dirty: boolean }>}
             */
            this.nativeCache = new Map();
            /** @type {Map<string, { blob: Blob, version: number }>} */
            this.nativePending = new Map();
            /** @type {Map<string, Promise<void>>} */
            this.nativeInflight = new Map();
            /** @type {Map<string, number>} */
            this.nativeVersions = new Map();
            this.nativeCacheBytes = 0;
            this.nativeCacheLimit = 256 * 1024 * 1024;
            /**
             * 导入后预取的原图内存快照，仅在处理批次中被使用，并在每次批次开始前校验文件戳。
             * @type {Map<string, { blob: Blob, stamp: string, bytes: number }>}
             */
            this.nativeOriginalCache = new Map();
            this.nativeOriginalCacheBytes = 0;
            this.nativeOriginalCacheLimit = 192 * 1024 * 1024;
            this.nativeOriginalBatchActive = false;
            this.nativePersistTimer = 0;
            this.nativePersistRunning = false;
            this.nativeBatchDepth = 0;
            this.ready = this._init();
        }

        /**
         * @param {boolean} [logSelection=true] 是否记录最终选中的存储后端
         */
        async _init(logSelection = true) {
            if (this.native) {
                this.preference = 'native';
                this.activeBackend = 'native';
                if (logSelection) logDebug(t('log.storage.label'), t('log.storage.usingNative'));
                setTimeout(() => {
                    updateCacheIndicator('Native');
                    updateCacheSelectOptions();
                }, 100);
                return;
            }

            // 读取用户偏好（直接读 localStorage，避免依赖尚未定义的 loadSetting）
            let saved = null;
            try { saved = localStorage.getItem('cacheBackend'); } catch (e) { /* 忽略 */ }
            this.preference = (saved === 'cache-api' || saved === 'indexeddb') ? saved : 'auto';

            // 由统一兼容层检测存储 API 基础可用性；实际 open 成功与否仍由下面确认
            const storageApis = BrowserSupport.detectStorageApis();
            const cacheApiSupported = storageApis.cacheApi;
            const indexedDbSupported = storageApis.indexedDb;

            // 根据偏好与可用性决定使用哪个后端
            let tryCacheApi = (this.preference === 'cache-api' || this.preference === 'auto') && cacheApiSupported;
            let tryIndexedDb = (this.preference === 'indexeddb' || this.preference === 'auto') && indexedDbSupported;

            // 如果首选不可用，强制走另一方
            if (this.preference === 'cache-api' && !cacheApiSupported) {
                tryCacheApi = false;
                tryIndexedDb = indexedDbSupported;
                logWarn(t('log.storage.label'), t('log.storage.cacheApiUnavailable'));
            }
            if (this.preference === 'indexeddb' && !indexedDbSupported) {
                tryIndexedDb = false;
                tryCacheApi = cacheApiSupported;
                logWarn(t('log.storage.label'), t('log.storage.indexedDbUnavailable'));
            }

            // 尝试 Cache API
            if (tryCacheApi) {
                try {
                    await caches.delete(this.cacheName);
                    this.backend = await caches.open(this.cacheName);
                    this.activeBackend = 'cache-api';
                    if (logSelection) logDebug(t('log.storage.label'), t('log.storage.usingCacheApi'));
                    setTimeout(() => {
                        updateCacheIndicator('Cache API');
                        updateCacheSelectOptions();
                    }, 100);
                    return;
                } catch (e) {
                    logWarn(t('log.storage.label'), t('log.storage.cacheApiDegraded', { msg: e.message || e }));
                    BrowserSupport.setAvailability('cacheApi', false);
                }
            }

            // 尝试 IndexedDB
            if (tryIndexedDb) {
                try {
                    await this._initIndexedDB();
                    await this._dbTransaction('readwrite', store => store.clear());
                    this.activeBackend = 'indexeddb';
                    if (logSelection) logDebug(t('log.storage.label'), t('log.storage.usingIndexedDb'));
                    setTimeout(() => {
                        updateCacheIndicator('IndexedDB');
                        updateCacheSelectOptions();
                    }, 100);
                    return;
                } catch (e) {
                    logWarn(t('log.storage.label'), t('log.storage.indexedDbFailed', { msg: e.message || e }));
                    BrowserSupport.setAvailability('indexedDb', false);
                }
            }

            // 两个都不可用（极端情况）
            this.activeBackend = 'none';
            logError(t('log.storage.label'), t('log.storage.allBackendsUnavailable'));
            setTimeout(() => updateCacheSelectOptions(), 100);
        }

        /**
         * 运行时切换存储后端（立即生效，无需刷新页面）
         * 切换时会自动迁移旧后端的所有缓存数据到新后端，避免数据丢失
         * @param {'auto'|'cache-api'|'indexeddb'} newPreference
         */
        async reinit(newPreference) {
            // 桌面端的存储由原生会话层决定，网页缓存方案设置不参与迁移。
            if (this.native) return;
            // 自旋锁：等待上一次 reinit 完成，防止并发调用导致数据迁移竞争
            if (this._reinitializing) {
                try { await this._reinitializing; } catch (e) { /* 前次切换失败，继续尝试 */ }
            }
            /** @type {(value?: unknown) => void} */
            let _resolveReinitializing = () => {};
            this._reinitializing = new Promise(function(resolve) { _resolveReinitializing = resolve; });

            try {
                // 先等待当前正在进行的初始化完成，避免与首次 _init 并发
                try { await this.ready; } catch (e) { /* 初始化失败也继续走重置流程 */ }

                this.preference = newPreference;

                // 解析 auto → 实际后端，同一后端无需迁移
                const effective = newPreference === 'auto'
                    ? (BrowserSupport.isAvailable('cacheApi') ? 'cache-api' : (BrowserSupport.isAvailable('indexedDb') ? 'indexeddb' : ''))
                    : newPreference;
                if (effective && effective === this.activeBackend) return;

                // 读取旧后端所有数据
                const oldData = new Map();
                let readFailureCount = 0;
                try {
                    if (this.activeBackend === 'cache-api' && this.backend) {
                        const keys = await this.backend.keys();
                        for (const request of keys) {
                            try {
                                const key = (typeof request === 'string' ? request : request.url).split('/').pop();
                                const res = await this.backend.match(request);
                                if (res) oldData.set(key, await res.blob());
                            } catch (e) {
                                readFailureCount++;
                            }
                        }
                    } else if (this.activeBackend === 'indexeddb' && this.db) {
                        await new Promise((resolve, reject) => {
                            const tx = this.db.transaction([this.storeName], 'readonly');
                            const s = tx.objectStore(this.storeName);
                            Promise.all([
                                new Promise(r => { const req = s.getAllKeys(); req.onsuccess = () => r(req.result); req.onerror = () => r([]); }),
                                new Promise(r => { const req = s.getAll(); req.onsuccess = () => r(req.result); req.onerror = () => r([]); })
                            ]).then((results) => {
                                const keys = /** @type {IDBValidKey[]} */ (results[0]);
                                const values = /** @type {any[]} */ (results[1]);
                                keys.forEach((k, i) => { if (values[i] !== undefined) oldData.set(k, values[i]); });
                                resolve();
                            }).catch(() => resolve());
                            tx.onerror = () => reject(tx.error);
                        });
                    }
                } catch (e) {
                    logError(t('log.storage.label'), t('log.storage.migrationReadFailed', { msg: e.message || e }));
                }
                if (readFailureCount > 0) {
                    logWarn(t('log.storage.label'), t('log.storage.migrationReadSkipped', { n: readFailureCount }));
                }

                // 清空旧后端
                try {
                    if (this.activeBackend === 'cache-api' && this.backend) {
                        const keys = await this.backend.keys();
                        await Promise.all(keys.map(k => this.backend.delete(k)));
                    } else if (this.activeBackend === 'indexeddb' && this.db) {
                        await this._dbTransaction('readwrite', store => store.clear());
                    }
                } catch (e) { /* 清理失败不影响切换 */ }

                // 初始化新后端（先清旧再建新：旧后端数据已安全快照至 oldData）
                this.backend = null;
                this.db = null;
                this.activeBackend = '';
                // 切换完成由调用方统一记录“缓存方案已切换”，这里不再重复记录“使用 X”
                this.ready = this._init(false);
                await this.ready;

                // 验证新后端已就绪：若 _init 全部失败，迁移数据将无处写入
                if (!this.backend && !this.db && oldData.size > 0) {
                    const targetLabel = newPreference === 'auto'
                        ? t('storage.switchTargetAuto')
                        : (newPreference === 'cache-api' ? t('storage.cacheApi') : t('storage.indexeddb'));
                    logError(t('log.storage.label'),
                        t('log.storage.switchFailedDataLost', { target: targetLabel, n: oldData.size }));
                }

                // 迁移数据到新后端：按 activeBackend 显式分派，避免依赖 this.backend 的隐式真假
                if (oldData.size > 0) {
                    const writeToCacheApi = this.activeBackend === 'cache-api' && this.backend;
                    const writeToIndexedDb = this.activeBackend === 'indexeddb' && this.db;
                    let migrated = 0, failed = 0;
                    for (const [key, blob] of oldData) {
                        if (writeToCacheApi) {
                            try {
                                const res = new Response(blob, {
                                    headers: { 'Content-Type': blob.type || 'image/png' }
                                });
                                await this.backend.put(key, res);
                                migrated++;
                            } catch (e) { failed++; }
                        } else if (writeToIndexedDb) {
                            try {
                                await this._dbTransaction('readwrite', store => store.put(blob, key));
                                migrated++;
                            } catch (e) { failed++; }
                        } else {
                            // 无可用后端：逐条记录失败
                            failed++;
                        }
                    }
                    if (migrated > 0) {
                        const extra = failed > 0 ? t('log.storage.migratedFailedPart', { n: failed }) : '';
                        const logMigrated = failed > 0 ? logWarn : logInfo;
                        logMigrated(t('log.storage.label'), t('log.storage.migrated', { n: migrated, extra: extra }));
                    } else if (failed > 0) {
                        logError(t('log.storage.label'), t('log.storage.migrationAllFailed', { n: oldData.size }));
                    }
                }

                // 刷新缩略图
                if (images.length > 0) await refreshAllThumbnails();
            } finally {
                _resolveReinitializing();
                this._reinitializing = null;
            }
        }

        async _initIndexedDB() {
            return new Promise((resolve, reject) => {
                const request = indexedDB.open(this.dbName, 1);
                request.onerror = () => reject(request.error);
                request.onsuccess = () => {
                    this.db = request.result;
                    resolve();
                };
                request.onupgradeneeded = () => {
                    const db = request.result;
                    if (!db.objectStoreNames.contains(this.storeName)) {
                        db.createObjectStore(this.storeName);
                    }
                };
            });
        }

        /**
         * 写入桌面端内存 LRU 缓存。未写回磁盘的条目不会被淘汰。
         * @param {string} key
         * @param {Blob} blob
         * @param {boolean} dirty
         */
        _nativeCacheSet(key, blob, dirty) {
            const previous = this.nativeCache.get(key);
            if (previous) {
                this.nativeCacheBytes -= previous.bytes;
                this.nativeCache.delete(key);
            }
            const bytes = blob.size || 0;
            if (!dirty && bytes > this.nativeCacheLimit) return;
            this.nativeCache.set(key, { blob: blob, bytes: bytes, dirty: dirty });
            this.nativeCacheBytes += bytes;
            this._nativeTrimCache();
        }

        /**
         * @param {string} key
         */
        _nativeCacheRemove(key) {
            const entry = this.nativeCache.get(key);
            if (!entry) return;
            this.nativeCache.delete(key);
            this.nativeCacheBytes -= entry.bytes;
        }

        _nativeTrimCache() {
            if (this.nativeCacheBytes <= this.nativeCacheLimit) return;
            for (const [key, entry] of this.nativeCache) {
                if (this.nativeCacheBytes <= this.nativeCacheLimit) break;
                if (entry.dirty) continue;
                this.nativeCache.delete(key);
                this.nativeCacheBytes -= entry.bytes;
            }
        }

        /**
         * @param {string} key
         * @returns {Blob | null}
         */
        _nativeCacheGet(key) {
            const entry = this.nativeCache.get(key);
            if (!entry) return null;
            // 刷新 LRU 顺序。
            this.nativeCache.delete(key);
            this.nativeCache.set(key, entry);
            return entry.blob;
        }

        /**
         * @param {string} imageId
         * @param {Blob} blob
         * @param {string} stamp
         */
        _nativeOriginalSet(imageId, blob, stamp) {
            this._nativeOriginalRemove(imageId);
            const bytes = blob.size || 0;
            if (bytes > this.nativeOriginalCacheLimit) return;
            this.nativeOriginalCache.set(imageId, { blob: blob, stamp: stamp, bytes: bytes });
            this.nativeOriginalCacheBytes += bytes;
            while (this.nativeOriginalCacheBytes > this.nativeOriginalCacheLimit) {
                const oldest = this.nativeOriginalCache.entries().next().value;
                if (!oldest) break;
                this.nativeOriginalCache.delete(oldest[0]);
                this.nativeOriginalCacheBytes -= oldest[1].bytes;
            }
        }

        /**
         * @param {string} imageId
         */
        _nativeOriginalRemove(imageId) {
            const entry = this.nativeOriginalCache.get(imageId);
            if (!entry) return;
            this.nativeOriginalCache.delete(imageId);
            this.nativeOriginalCacheBytes -= entry.bytes;
        }

        /**
         * 导入后并行预取原图到有界内存缓存；读取失败或超限量时保持普通按需读取。
         * @param {{ id: string, size?: number, mime?: string }[]} items
         */
        async prefetchOriginals(items) {
            if (!this.native || !Array.isArray(items) || items.length === 0) return;
            /** @type {{ id: string, mime: string }[]} */
            const targets = [];
            let plannedBytes = 0;
            for (const item of items) {
                if (!item || !item.id || this.nativeOriginalCache.has(item.id)) continue;
                const size = Number(item.size) || 0;
                if (size <= 0 || size > this.nativeOriginalCacheLimit) continue;
                if (plannedBytes + size > this.nativeOriginalCacheLimit) continue;
                plannedBytes += size;
                targets.push({ id: item.id, mime: item.mime || '' });
            }
            if (targets.length === 0) return;
            /** @type {Record<string, string | null> | null} */
            let stamps = null;
            try {
                stamps = await /** @type {any} */ (window.DesktopBridge).getOriginalStamps(targets.map(item => item.id));
            } catch (_) {
                return;
            }
            if (!stamps || typeof stamps !== 'object') return;
            let cursor = 0;
            const worker = async () => {
                while (cursor < targets.length) {
                    const target = targets[cursor++];
                    const stamp = stamps && stamps[target.id];
                    if (!stamp || this.nativeOriginalCache.has(target.id)) continue;
                    try {
                        const bytes = await /** @type {any} */ (window.DesktopBridge).readStorageKey(`original_${target.id}`);
                        if (!bytes) continue;
                        this._nativeOriginalSet(target.id, new Blob([bytes], { type: target.mime }), String(stamp));
                    } catch (_) {
                        // 预取失败不影响导入；处理阶段的可读性由正常读取路径报告。
                    }
                }
            };
            const workers = [];
            for (let i = 0; i < Math.min(8, targets.length); i++) workers.push(worker());
            await Promise.all(workers);
        }

        /**
         * 批量处理开始前校验原图快照；文件被修改或移动时立即丢弃旧内容。
         * @param {string[]} imageIds
         */
        async prepareNativeOriginalBatch(imageIds) {
            if (!this.native) return;
            const cachedIds = Array.isArray(imageIds)
                ? imageIds.filter(id => this.nativeOriginalCache.has(id))
                : [];
            if (cachedIds.length > 0) {
                /** @type {Record<string, string | null> | null} */
                let stamps = null;
                try {
                    stamps = await /** @type {any} */ (window.DesktopBridge).getOriginalStamps(cachedIds);
                } catch (_) {
                    stamps = null;
                }
                if (!stamps) {
                    for (const id of cachedIds) this._nativeOriginalRemove(id);
                } else {
                    for (const id of cachedIds) {
                        const entry = this.nativeOriginalCache.get(id);
                        if (entry && (!stamps[id] || String(stamps[id]) !== entry.stamp)) {
                            this._nativeOriginalRemove(id);
                        }
                    }
                }
            }
            this.nativeOriginalBatchActive = true;
        }

        endNativeOriginalBatch() {
            this.nativeOriginalBatchActive = false;
        }

        _nativePersistAllowed() {
            return this.nativeBatchDepth === 0 || this.nativeCacheBytes > this.nativeCacheLimit;
        }

        /**
         * 在空闲时把派生图片写回 Rust 会话目录。批处理期间暂停，避免和 Worker 抢主线程与 IPC。
         */
        _scheduleNativePersist() {
            if (!this.native || !this._nativePersistAllowed() || this.nativePersistTimer ||
                this.nativePersistRunning || this.nativePending.size === 0) return;
            this.nativePersistTimer = window.setTimeout(() => {
                this.nativePersistTimer = 0;
                void this._runNativePersist();
            }, 0);
        }

        async _runNativePersist() {
            if (!this.native || this.nativePersistRunning || !this._nativePersistAllowed()) return;
            this.nativePersistRunning = true;
            try {
                while (this._nativePersistAllowed() && this.nativePending.size > 0) {
                    const next = this.nativePending.entries().next().value;
                    if (!next) break;
                    const key = next[0];
                    const job = next[1];
                    this.nativePending.delete(key);
                    if ((this.nativeVersions.get(key) || 0) !== job.version) continue;

                    const task = (async () => {
                        await /** @type {any} */ (window.DesktopBridge).writeTemp(key, job.blob);
                    })();
                    this.nativeInflight.set(key, task);
                    try {
                        await task;
                        if ((this.nativeVersions.get(key) || 0) === job.version) {
                            const entry = this.nativeCache.get(key);
                            if (entry && entry.blob === job.blob) entry.dirty = false;
                            this._nativeTrimCache();
                        }
                    } catch (error) {
                        if ((this.nativeVersions.get(key) || 0) === job.version) {
                            const entry = this.nativeCache.get(key);
                            if (entry) entry.dirty = true;
                            if (typeof logWarn === 'function') {
                                logWarn(t('log.storage.label'), t('error.storageWriteFailed', {
                                    msg: error && error.message ? error.message : String(error)
                                }));
                            }
                            // 失败后保留内存结果并延迟重试，不阻塞当前界面操作。
                            window.setTimeout(() => {
                                if (!this.native || this.nativePending.has(key)) return;
                                if ((this.nativeVersions.get(key) || 0) !== job.version) return;
                                this.nativePending.set(key, job);
                                this._scheduleNativePersist();
                            }, 2000);
                        }
                    } finally {
                        if (this.nativeInflight.get(key) === task) this.nativeInflight.delete(key);
                    }
                }
            } finally {
                this.nativePersistRunning = false;
                if (this.nativePending.size > 0) this._scheduleNativePersist();
            }
        }

        /** 批处理或导出期间暂停派生缓存的后台写回。 */
        beginNativeBatch() {
            if (!this.native) return;
            this.nativeBatchDepth++;
            if (this.nativePersistTimer) {
                window.clearTimeout(this.nativePersistTimer);
                this.nativePersistTimer = 0;
            }
        }

        endNativeBatch() {
            if (!this.native) return;
            this.nativeBatchDepth = Math.max(0, this.nativeBatchDepth - 1);
            this._scheduleNativePersist();
        }

        /**
         * @param {string} key
         * @param {Blob} blob
         */
        async set(key, blob) {
            await this.ready;
            try {
                if (this.native) {
                    this.nativeTypes.set(key, blob.type || '');
                    const version = (this.nativeVersions.get(key) || 0) + 1;
                    this.nativeVersions.set(key, version);
                    this._nativeCacheSet(key, blob, true);
                    this.nativePending.set(key, { blob: blob, version: version });
                    this._scheduleNativePersist();
                    return;
                }
                if (this.backend) {
                    const response = new Response(blob, {
                        headers: { 'Content-Type': blob.type || 'image/png' }
                    });
                    await this.backend.put(key, response);
                } else {
                    await this._dbTransaction('readwrite', store => store.put(blob, key));
                }
            } catch (err) {
                const name = (err && err.name) || '';
                if (name === 'QuotaExceededError') {
                    const quotaErr = /** @type {Error & {type?: string}} */ (new Error(t('error.quotaExceeded')));
                    quotaErr.type = 'quota';
                    throw quotaErr;
                }
                const storageErr = /** @type {Error & {type?: string}} */ (new Error(t('error.storageWriteFailed', { msg: err.message || err })));
                storageErr.type = 'storage';
                storageErr.cause = err;
                throw storageErr;
            }
        }

        /**
         * @returns {Promise<Blob | null>}
         * @param {string} key
         */
        async get(key) {
            await this.ready;
            if (this.native) {
                const keyText = String(key);
                if (this.nativeOriginalBatchActive && keyText.startsWith('original_')) {
                    const imageId = keyText.slice('original_'.length);
                    const snapshot = this.nativeOriginalCache.get(imageId);
                    if (snapshot) {
                        this.nativeOriginalCache.delete(imageId);
                        this.nativeOriginalCache.set(imageId, snapshot);
                        return snapshot.blob;
                    }
                }
                const cached = this._nativeCacheGet(key);
                if (cached) return cached;
                const bytes = await /** @type {any} */ (window.DesktopBridge).readStorageKey(key);
                if (!bytes) return null;
                const blob = new Blob([bytes], { type: this.nativeTypes.get(key) || '' });
                // 原图必须每次重新读取，确保外部修改原文件后能拿到最新内容。
                if (!keyText.startsWith('original_')) this._nativeCacheSet(key, blob, false);
                return blob;
            }
            if (this.backend) {
                const response = await this.backend.match(key);
                if (!response) return null;
                return response.blob();
            } else {
                return this._dbTransaction('readonly', store => store.get(key));
            }
        }

        /**
         * 桌面端原图文件已由 Rust 按图片 ID 登记，这里只记录界面读取所需的 MIME。
         * 网页端不会调用此方法。
         * @param {string} imageId
         * @param {string} mime
         */
        async registerOriginal(imageId, mime) {
            if (!this.native) throw new Error(t('desktop.unsupportedInBrowser'));
            this.nativeTypes.set(`original_${imageId}`, mime || '');
        }

        /**
         * 读取图片当前版本。未处理过的图片只保存了 original_ 备份，
         * 此时回退到 original_，避免导入时重复写入一份完全相同的数据。
         * @param {string} imageId
         * @returns {Promise<Blob | null>}
         */
        async getCurrent(imageId) {
            // 桌面端当前版本只会在本次页面会话中通过 storage.set 创建；
            // 未创建时直接读原图，省去一次必然为空的 Tauri IPC 往返。
            if (this.native && !this.nativeTypes.has(`current_${imageId}`)) {
                return this.get(`original_${imageId}`);
            }
            const current = await this.get(`current_${imageId}`);
            if (current) return current;
            return this.get(`original_${imageId}`);
        }

        /**
         * @param {string} key
         */
        async delete(key) {
            await this.ready;
            if (this.native) {
                if (String(key).startsWith('original_')) {
                    this._nativeOriginalRemove(String(key).slice('original_'.length));
                }
                const version = (this.nativeVersions.get(key) || 0) + 1;
                this.nativeVersions.set(key, version);
                this.nativePending.delete(key);
                this._nativeCacheRemove(key);
                this.nativeTypes.delete(key);
                const inflight = this.nativeInflight.get(key);
                if (inflight) {
                    try { await inflight; } catch (_) { /* 在途写入失败由该任务自行记录 */ }
                }
                // 等待期间若又写入了新版本，则保留新版本，避免旧删除把新结果删掉。
                if ((this.nativeVersions.get(key) || 0) !== version) return;
                await /** @type {any} */ (window.DesktopBridge).deleteStorageKey(key);
                return;
            }
            if (this.backend) {
                await this.backend.delete(key);
            } else {
                return this._dbTransaction('readwrite', store => store.delete(key));
            }
        }

        async clear() {
            await this.ready;
            if (this.native) {
                const keys = new Set([
                    ...this.nativeCache.keys(),
                    ...this.nativePending.keys(),
                    ...this.nativeInflight.keys()
                ]);
                for (const key of keys) {
                    this.nativeVersions.set(key, (this.nativeVersions.get(key) || 0) + 1);
                }
                this.nativePending.clear();
                this.nativeCache.clear();
                this.nativeCacheBytes = 0;
                this.nativeOriginalCache.clear();
                this.nativeOriginalCacheBytes = 0;
                this.nativeTypes.clear();
                if (this.nativePersistTimer) {
                    window.clearTimeout(this.nativePersistTimer);
                    this.nativePersistTimer = 0;
                }
                await /** @type {any} */ (window.DesktopBridge).clearSession();
                return;
            }
            if (this.backend) {
                try {
                    await caches.delete(this.cacheName);
                    this.backend = await caches.open(this.cacheName);
                } catch (e) {
                    this.backend = null;
                    // 尝试回退到 IndexedDB，避免存储功能整体瘫痪
                    try {
                        await this._initIndexedDB();
                        this.activeBackend = 'indexeddb';
                        await this._dbTransaction('readwrite', store => store.clear());
                        logWarn(t('log.storage.label'), t('log.storage.cacheApiRebuildFellBack', { msg: e.message || e }));
                    } catch (e2) {
                        logWarn(t('log.storage.label'), t('log.storage.cacheApiRecreateFailed', { msg: e.message || e }));
                        logError(t('log.storage.label'), t('log.storage.indexedDbFallbackFailed', { msg: e2.message || e2 }));
                        this.activeBackend = 'none';
                    }
                }
            } else if (this.db) {
                return this._dbTransaction('readwrite', store => store.clear());
            } else {
                logWarn(t('log.storage.label'), t('log.storage.clearNoBackend'));
            }
        }

        /**
         * IndexedDB 事务 Promise 封装，消除重复的事务样板代码
         * @param {IDBTransactionMode} mode
         * @param {(store: IDBObjectStore) => any} operationFn
         */
        _dbTransaction(mode, operationFn) {
            if (!this.db) {
                throw new Error(t('error.indexedDbNotInit'));
            }
            return new Promise((resolve, reject) => {
                const transaction = this.db.transaction([this.storeName], mode);
                const store = transaction.objectStore(this.storeName);
                const request = operationFn(store);
                transaction.onerror = () => reject(transaction.error);
                request.onerror = () => reject(request.error);
                request.onsuccess = () => resolve(request.result);
            });
        }

        /**
         * 删除指定图片的所有关联数据（原始、当前、缩略图）
         * @param {string} id
         */
        async deleteImageData(id) {
            if (this.native) {
                for (const key of [`original_${id}`, `current_${id}`, `thumb_${id}`]) {
                    this.nativeVersions.set(key, (this.nativeVersions.get(key) || 0) + 1);
                    this.nativePending.delete(key);
                    this._nativeCacheRemove(key);
                    this.nativeTypes.delete(key);
                }
                this._nativeOriginalRemove(id);
                await /** @type {any} */ (window.DesktopBridge).deleteImage(id);
                return;
            } else if (this.backend) {
                // Cache API：三路并发删除安全
                await Promise.all([
                    this.delete(`original_${id}`),
                    this.delete(`current_${id}`),
                    this.delete(`thumb_${id}`)
                ]);
            } else if (this.db) {
                // IndexedDB：合并在单事务中执行，避免并发事务冲突
                // _dbTransaction 依赖返回值绑定 onerror/onsuccess，故 return 最后一个 delete 的请求
                await this._dbTransaction('readwrite', store => {
                    store.delete(`original_${id}`);
                    store.delete(`current_${id}`);
                    return store.delete(`thumb_${id}`);
                });
            } else {
                logWarn(t('log.storage.label'), t('log.storage.deleteNoBackend', { id: id }));
            }
        }
    }
