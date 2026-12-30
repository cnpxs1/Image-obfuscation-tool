const BUILTIN_LANGS_JSON={"zh-CN":String.raw`{
    "meta": {
        "id": "zh-CN",
        "name": "简体中文",
        "lang": "zh-CN",
        "author": ""
    },
    "app": {
        "title": "图片混淆工具",
        "metaDescription": "基于希尔伯特曲线的在线图片混淆工具，支持批量处理、ZIP导入导出",
        "description": "基于希尔伯特曲线的图片混淆。混淆算法保持像素的空间相关性，混淆图被压缩仍能保持色彩。",
        "footerNote": "仅供技术交流使用",
        "licenseLink": "开源许可证"
    },
    "shell": {
        "skipToContent": "跳到主要内容",
        "menu": "打开导航",
        "theme": "切换主题",
        "navTitle": "图片",
        "libraryTitle": "图片库",
        "navAll": "全部",
        "navOriginal": "原始",
        "navEncrypted": "已混淆",
        "navDecrypted": "已解混淆",
        "batchTitle": "批量操作",
        "outputTitle": "输出",
        "performanceTitle": "性能",
        "storageTitle": "存储",
        "storageUsed": "已用 {used} / {quota}",
        "storageUnavailable": "存储用量信息不可用",
        "primaryActions": "主要操作",
        "content": "图片列表",
        "import": "导入",
        "encrypt": "混淆",
        "restore": "还原",
        "save": "保存"
    },
    "common": {
        "encrypt": "混淆",
        "decrypt": "解混淆",
        "restore": "还原",
        "encryptAll": "混淆所有",
        "encryptSelected": "混淆所选",
        "decryptAll": "解混淆所有",
        "decryptSelected": "解混淆所选",
        "restoreAll": "还原所有",
        "restoreSelected": "还原所选",
        "selectAll": "全选",
        "clearSelection": "清空选择",
        "deselectAll": "取消选择",
        "deleteSelected": "删除所选",
        "saveAll": "保存所有",
        "saveSelected": "保存所选",
        "addImages": "添加图片",
        "close": "关闭",
        "expand": "展开",
        "collapse": "收起",
        "saveFormat": "保存格式:",
        "threadCount": "处理线程数",
        "threadCountTooltip": "含主线程",
        "decrease": "减少",
        "increase": "增加",
        "quality": "质量",
        "zipDownloadOn": "打包下载",
        "zipDownloadOff": "逐个下载",
        "zipDownloadAria": "打包下载开关",
        "delete": "删除",
        "save": "保存"
    },
    "op": {
        "encrypt": "混淆",
        "decrypt": "解混淆",
        "restore": "还原"
    },
    "action": {
        "process": "处理",
        "save": "保存",
        "refresh": "刷新",
        "prepare": "准备图片",
        "compress": "压缩",
        "add": "添加图片",
        "parseZip": "解析 ZIP",
        "finishZip": "完成 ZIP",
        "refreshThumbs": "刷新缩略图",
        "prewarm": "预热曲线"
    },
    "dropzone": {
        "title": "拖拽图片文件到这里，或点击选择文件",
        "subtitle": "支持 PNG、JPG、BMP、WebP 及 ZIP 批量导入",
        "addButton": "添加图片",
        "dropHint": "松开以导入图片"
    },
    "counter": {
        "total": "共 {n} 张图片",
        "totalOne": "共 {n} 张图片"
    },
    "empty": {
        "title": "还没有图片",
        "desc": "拖入图片或选择文件开始，所有处理都在本地完成。"
    },
    "status": {
        "original": "原始图片",
        "unknownSize": "尺寸未知",
        "formatLine": "格式：{fmt} | {size}",
        "encrypted": "已混淆",
        "encryptedMulti": "已{n}次混淆",
        "decrypted": "已解混淆",
        "decryptedMulti": "已{n}次解混淆"
    },
    "progress": {
        "processing": "正在处理 {n} 张图片...",
        "saving": "正在保存 {n} 张图片...",
        "savingSingle": "正在保存 \"{name}\"...",
        "refreshingThumbs": "正在刷新缩略图 ({cur}/{total})...",
        "parsingZip": "正在解析 ZIP 文件...",
        "addingZip": "正在添加 {n} 张图片...",
        "preparingZip": "正在准备打包 {n} 张图片...",
        "finishingZip": "正在完成 ZIP 文件...",
        "importing": "开始导入 {parts}",
        "partImages": "{n} 张图片",
        "partZips": "{n} 个 ZIP 文件",
        "barText": "正在{action} {cur}/{total} ({pct}%)"
    },
    "toast": {
        "selectFirst": "请先选择图片",
        "processFailed": "处理失败",
        "saveFailed": "保存失败",
        "singleDone": "\"{name}\" 处理完成",
        "singleFailed": "\"{name}\" 处理失败",
        "singleSaved": "\"{name}\" 保存完成",
        "singleSaveFailed": "\"{name}\" 保存失败",
        "busy": "正在处理其他操作，请稍后",
        "allUnsupported": "所有 {n} 个文件都不支持",
        "added": "已添加 {n} 张图片",
        "addedPartial": "已添加 {n} 张图片，{m} 个文件被拒绝或读取失败",
        "allRejected": "所有 {n} 个文件都被拒绝或读取失败",
        "listModeNoThumbs": "当前为列表模式，不显示缩略图，无需刷新",
        "nothingToRefresh": "没有图片需要刷新",
        "refreshFailed": "刷新缩略图失败",
        "gridMode": "已切换到网格视图（显示缩略图）",
        "listMode": "已切换到列表视图（不显示缩略图，节省内存）",
        "selectToDelete": "请先选择要删除的图片",
        "processingBusy": "正在处理中，请稍后...",
        "allSucceeded": "全部{action}成功 ({n} 张)",
        "allFailed": "全部{action}失败 ({n} 张)",
        "partial": "成功 {ok} 张，失败 {fail} 张"
    },
    "confirm": {
        "migrateCache": "切换缓存方案将迁移全部 {n} 张图片的缓存数据，是否继续？\n\n目标方案：{label}",
        "clearLocalStorage": "确定要清除全部 localStorage 数据吗？\n\n页面将刷新以应用默认设置。"
    },
    "alert": {
        "storageFull": "存储空间已满，无法添加图片。\n\n请删除部分已导入的图片后重试，或减少单次导入的图片数量。",
        "storageFailed": "图片存储失败: {msg}",
        "deleteFailed": "删除图片失败: {msg}",
        "viewerLoadFailed": "Viewer.js 资源加载失败\n\n系统将使用基础图片查看器为您展示图片。\n如需完整功能，请检查网络连接或本地资源后刷新页面。",
        "popupBlocked": "请允许弹出窗口以查看许可证信息",
        "processingBusy": "正在处理中，请稍后..."
    },
    "error": {
        "unknown": "未知错误",
        "dataMissing": "图片数据不存在",
        "webpUnsupported": "浏览器不支持 WebP",
        "originalMissing": "原始图片数据不存在",
        "canvasToBlobNull": "Canvas toBlob 返回 null（格式：{mime}）",
        "workerFailed": "Web Worker处理失败: {msg}",
        "workerMessageFailed": "Web Worker消息传输失败",
        "quotaExceeded": "存储空间已满，请清理部分图片后重试",
        "storageWriteFailed": "存储写入失败: {msg}",
        "indexedDbNotInit": "IndexedDB 未初始化，存储操作不可用"
    },
    "settings": {
        "title": "高级设置",
        "qualityTitle": "图片质量",
        "qualityDesc": "用于 JPG、WebP 等有损格式的输出质量控制",
        "qualityLabel": "质量",
        "losslessWebp": "无损WebP",
        "losslessWebpTooltip": "开启后WebP忽略质量参数",
        "backgroundTitle": "背景色",
        "backgroundDesc": "用于 JPEG、BMP 等无透明通道的格式的背景填充",
        "debugTitle": "调试",
        "debugDesc": "日志输出、存储行为与图片查看器配置",
        "storageConfig": "存储配置",
        "viewerJs": "Viewer.js",
        "pickrJs": "Pickr",
        "timer": "处理计时",
        "cacheBackend": "缓存方案",
        "logLevel": "日志级别",
        "clearConfig": "清除配置",
        "hex": "HEX:",
        "r": "R:",
        "g": "G:",
        "b": "B:"
    },
    "storage": {
        "auto": "Auto",
        "cacheApi": "Cache API",
        "indexeddb": "IndexedDB",
        "unavailable": "不可用",
        "indicatorCacheApi": "当前使用 Cache API 存储(性能更优)",
        "indicatorIndexedDb": "当前使用 IndexedDB 存储",
        "switchTargetAuto": "自动选择（Cache API / IndexedDB 均不可用）"
    },
    "log": {
        "title": "日志",
        "clear": "清空日志",
        "empty": "暂无日志",
        "searchEmpty": "没有匹配的日志",
        "searchPlaceholder": "搜索日志",
        "timestamp": "显示时间戳",
        "autoscroll": "自动滚动",
        "copy": "复制过滤后的日志",
        "copied": "日志已复制",
        "copyFailed": "复制失败",
        "jumpLatest": "跳到最新",
        "minimize": "最小化",
        "restoreWindow": "展开",
        "dock": "停靠到底部",
        "undock": "取消停靠",
        "status": "共 {total} 条 / 过滤后 {shown} 条",
        "statusTotal": "共 {total} 条",
        "common": {
            "processFailed": "处理失败: {msg}",
            "saveFailed": "保存失败: {msg}",
            "failed": "失败: {msg}",
            "addFailed": "添加失败: {msg}",
            "imageNotFound": "未找到指定图片: {id}",
            "initFailed": "初始化失败: {msg}",
            "imageLoadFailed": "图片加载失败",
            "sourcesFailed": "所有源均加载失败，相关功能不可用"
        },
        "batch": "批量处理",
        "batchSave": "批量保存",
        "import": {
            "label": "图片导入",
            "done": "新增 {added} 张图片，失败 {failed} 个文件",
            "arrayBufferFailed": "arrayBuffer 读取失败，尝试 FileReader: {msg}",
            "fileReaderFailed": "FileReader 读取也失败，尝试 createImageBitmap 直接获取图像: {msg}",
            "convertedToPng": "已将图片转换为 PNG 格式存储（回退方案）",
            "extractFailed": "ZIP 解压失败: {msg}",
            "invalidEntriesSkipped": "ZIP 中有 {n} 个条目不是有效图片，已跳过",
            "workerFallback": "ZIP Worker 处理失败，改用主线程解压: {msg}",
            "invalidImageContent": "文件内容不是有效的图片格式"
        },
        "delete": {
            "label": "图片删除",
            "deletedSelected": "已删除 {n} 张选中的图片",
            "deletedImage": "已删除: {name}",
            "deleteError": "操作失败: {msg}"
        },
        "manage": "图片管理",
        "timer": {
            "label": "处理计时",
            "summary": "{op}处理 {n} 张图片，总耗时 {time}"
        },
        "storage": {
            "label": "存储适配层",
            "usingCacheApi": "使用 Cache API",
            "usingIndexedDb": "使用 IndexedDB",
            "cacheApiUnavailable": "Cache API 不可用，自动切换至 IndexedDB",
            "indexedDbUnavailable": "IndexedDB 不可用，自动切换至 Cache API",
            "cacheApiDegraded": "Cache API 不可用，降级到 IndexedDB: {msg}",
            "indexedDbFailed": "IndexedDB 不可用: {msg}",
            "allBackendsUnavailable": "所有存储后端均不可用，图片处理将无法缓存",
            "cacheBackendSwitched": "缓存方案已切换至: {label}",
            "switchFailed": "切换失败: {msg}",
            "actualBackend": "实际使用 {backend}",
            "switchFailedDataLost": "切换至 {target} 失败，{n} 条缓存数据丢失",
            "migrated": "已迁移 {n} 条缓存数据{extra}",
            "migratedFailedPart": "，{n} 条失败",
            "migrationReadFailed": "读取旧后端缓存失败: {msg}",
            "migrationReadSkipped": "有 {n} 条旧缓存读取失败，将无法迁移",
            "migrationAllFailed": "数据迁移全部失败：{n} 条数据无法写入新后端",
            "cacheApiRecreateFailed": "Cache API 重建失败: {msg}",
            "cacheApiRebuildFellBack": "已回退到 IndexedDB 并完成清理: {msg}",
            "indexedDbFallbackFailed": "IndexedDB 回退失败: {msg}",
            "clearNoBackend": "所有后端均不可用，无法执行清理操作",
            "deleteNoBackend": "删除图片 {id} 时无可用后端，可能产生缓存残留",
            "readTimeout": "存储读取超时"
        },
        "localStorage": {
            "label": "localStorage",
            "cleared": "数据已全部清除"
        },
        "zip": {
            "label": "ZIP",
            "unavailable": "fflate 未加载，打包功能不可用",
            "failed": "打包失败: {msg}",
            "createFailed": "创建失败: {msg}",
            "notLoaded": "fflate 未加载，无法解压 {name}",
            "timeout": "fflate 加载超时（{sec}s）",
            "internalError": "fflate 内部错误：AsyncZipDeflate ondata 回调未设置"
        },
        "thumbnail": {
            "label": "缩略图",
            "drawFailed": "绘制失败: {msg}",
            "updateFailed": "更新失败: {msg}",
            "loadFailed": "加载失败: {name} - {msg}"
        },
        "thumbs": {
            "label": "缩略图刷新",
            "blobMissing": "Blob 数据不存在",
            "done": "成功 {ok}，失败 {fail}",
            "processError": "处理出错: {msg}",
            "failedDetail": "失败详情: {name} - {msg}"
        },
        "viewer": {
            "label": "Viewer.js",
            "getImageDataFailed": "无法获取图片数据: {id}",
            "getBlobFailed": "获取图片 Blob 失败: {msg}",
            "galleryCreateFailed": "创建画廊容器失败: {msg}",
            "initError": "初始化过程中发生错误: {msg}",
            "destroyError": "销毁实例失败: {msg}",
            "loadFailedDetail": "资源加载失败",
            "loadTimeout": "加载超时 ({sec}s)",
            "previewRefreshFailed": "刷新当前预览失败: {msg}",
            "usingLocalFallback": "{type} 资源已降级到本地",
            "imageDataMissing": "图片数据不存在",
            "imageAlt": "图片 {n}",
            "imageLoadTimeout": "图片加载超时({n}s)",
            "imageGetException": "图片获取异常：{msg}",
            "loadedImages": "已加载 {n} 张图片",
            "loadedImagesPartial": "已加载{n}张图片，图片{ids}失败",
            "currentImageNotLoaded": "当前图片尚未加载完成",
            "targetImageNotFound": "未在 DOM 中找到目标图片：{id}"
        },
        "basicViewer": {
            "label": "基础图片查看器",
            "releaseBlobUrlFailed": "释放 Blob URL 失败: {msg}"
        },
        "color": {
            "label": "颜色选择器",
            "pickrNotLoaded": "Pickr 未加载"
        },
        "canvas": {
            "label": "Canvas池",
            "discarded": "丢弃尺寸异常的缓存 Canvas ({w}x{h})，重建 {key}"
        },
        "curveCache": {
            "label": "曲线缓存",
            "stats": "命中率 {hitRate}% ({hits}/{q}) | 条目 {size}/{max} | 频率 {minF}~{maxF} | 淘汰 {evictions} | 访问 {access}"
        },
        "webp": {
            "label": "WebP 支持检测",
            "result": "结果: {result}",
            "yes": "支持",
            "no": "不支持"
        },
        "worker": {
            "label": "Worker",
            "unavailable": "不可用，回退到同步处理: {msg}",
            "unavailableSerial": "不可用，已降级到串行处理",
            "poolExhausted": "线程已耗尽"
        },
        "serviceWorker": {
            "label": "Service Worker",
            "registered": "已注册: {scope}",
            "registerFailed": "注册失败: {msg}"
        },
        "overlay": {
            "label": "遮罩层",
            "cleaned": "已清理 {n} 个残留项",
            "cleanFailed": "清理失败: {msg}"
        },
        "runtime": {
            "label": "运行时错误",
            "uncaught": "未捕获异常: {msg}",
            "unhandledRejection": "未处理的 Promise 拒绝: {msg}"
        },
        "console": "控制台"
    },
    "view": {
        "switchTitle": "切换视图",
        "refreshTitle": "刷新列表",
        "loading": "加载中…",
        "clickToPreview": "点击预览图片"
    },
    "i18n": {
        "label": "界面语言",
        "getTemplate": "获取参考语言文件",
        "importBtn": "导入语言文件",
        "removeBtn": "删除当前语言",
        "hint": "支持选择内置语言，或导入 .json 格式的自定义语言文件（参考 i18n/template.json）",
        "imported": "已导入语言“{name}”",
        "replaceConfirm": "已存在同名自定义语言“{name}”，是否覆盖？",
        "invalidFile": "无法解析语言文件：{msg}",
        "reservedId": "语言标识 \"{id}\" 已被内置语言占用，请修改 [meta] id",
        "missingMeta": "语言文件缺少 [meta] 段或 name 字段",
        "removeConfirm": "确定要删除自定义语言“{name}”吗？"
    },
    "license": {
        "title": "开源许可证",
        "backToGallery": "返回图库",
        "pageTitle": "开源许可证 - 图片混淆工具",
        "toolDesc": "基于希尔伯特曲线的轻量化纯前端图像混淆/解混淆工具",
        "viewerDesc": "JavaScript 图像查看器",
        "fflateDesc": "8kB 超小体积，实现高性能压缩与解压缩",
        "pickrDesc": "轻量、可嵌入的 JavaScript 颜色选择器",
        "faviconTitle": "Favicon 素材",
        "faviconDesc": "根目录 favicon.svg 与 img/icons/favicon/ 下的网站图标及 PWA 素材（不含源代码），采用 CC BY-NC-SA 4.0 协议",
        "fullMpl": "完整MPL 2.0许可证",
        "viewFull": "查看完整许可证",
        "ccViewFull": "查看 CC BY-NC-SA 4.0 协议全文",
        "loadFailed": "许可证文件加载失败"
    },
    "zip": {
        "fileNamePrefix": "混淆图片",
        "noImages": "ZIP 文件中未找到支持的图片格式",
        "added": "已从 ZIP 添加 {n} 张图片{extra}",
        "addedFailedPart": "，{n} 个文件失败",
        "extractFailed": "ZIP 解压失败: {msg}",
        "packUnavailable": "ZIP 打包功能不可用（fflate 库未加载）",
        "streamError": "ZIP 流写入错误，打包中断",
        "noImagesToPack": "打包失败，没有可用的图片",
        "packDone": "打包完成，已下载 {n} 张图片{extra}",
        "packFailedPart": "，{n} 张失败",
        "createFailed": "ZIP 创建失败: {msg}"
    }
}
`,"en-US":String.raw`{
    "meta": {
        "id": "en-US",
        "name": "English",
        "lang": "en-US",
        "author": ""
    },
    "app": {
        "title": "Image Obfuscation Tool",
        "metaDescription": "An online image obfuscation tool based on Hilbert curves, with batch processing and ZIP import/export",
        "description": "Image obfuscation based on the Hilbert curve. The algorithm preserves spatial locality, so obfuscated images keep their colors even after compression.",
        "footerNote": "For technical communication only",
        "licenseLink": "Open Source License"
    },
    "shell": {
        "skipToContent": "Skip to main content",
        "menu": "Open navigation",
        "theme": "Toggle theme",
        "navTitle": "Images",
        "libraryTitle": "Library",
        "navAll": "All",
        "navOriginal": "Original",
        "navEncrypted": "Obfuscated",
        "navDecrypted": "Decrypted",
        "batchTitle": "Batch actions",
        "outputTitle": "Output",
        "performanceTitle": "Performance",
        "storageTitle": "Storage",
        "storageUsed": "{used} of {quota} used",
        "storageUnavailable": "Storage usage information unavailable",
        "primaryActions": "Primary actions",
        "content": "Image list",
        "import": "Import",
        "encrypt": "Obfuscate",
        "restore": "Restore",
        "save": "Save"
    },
    "common": {
        "encrypt": "Obfuscate",
        "decrypt": "Deobfuscate",
        "restore": "Restore",
        "encryptAll": "Obfuscate All",
        "encryptSelected": "Obfuscate Selected",
        "decryptAll": "Deobfuscate All",
        "decryptSelected": "Deobfuscate Selected",
        "restoreAll": "Restore All",
        "restoreSelected": "Restore Selected",
        "selectAll": "Select All",
        "clearSelection": "Clear Selection",
        "deselectAll": "Deselect",
        "deleteSelected": "Delete Selected",
        "saveAll": "Save All",
        "saveSelected": "Save Selected",
        "addImages": "Add Images",
        "close": "Close",
        "expand": "Expand",
        "collapse": "Collapse",
        "saveFormat": "Save format:",
        "threadCount": "Processing threads",
        "threadCountTooltip": "Includes the main thread",
        "decrease": "Decrease",
        "increase": "Increase",
        "quality": "Quality",
        "zipDownloadOn": "ZIP download",
        "zipDownloadOff": "Download one by one",
        "zipDownloadAria": "ZIP download toggle",
        "delete": "Delete",
        "save": "Save"
    },
    "op": {
        "encrypt": "Obfuscate",
        "decrypt": "Deobfuscate",
        "restore": "Restore"
    },
    "action": {
        "process": "processing",
        "save": "saving",
        "refresh": "refreshing",
        "prepare": "preparing images",
        "compress": "compressing",
        "add": "adding images",
        "parseZip": "parsing ZIP",
        "finishZip": "finishing ZIP",
        "refreshThumbs": "refreshing thumbnails",
        "prewarm": "prewarming curves"
    },
    "dropzone": {
        "title": "Drag image files here, or click to select files",
        "subtitle": "Supports PNG, JPG, BMP, WebP and ZIP batch import",
        "addButton": "Add Images",
        "dropHint": "Drop to import images"
    },
    "counter": {
        "total": "{n} images in total",
        "totalOne": "{n} image in total"
    },
    "empty": {
        "title": "No images yet",
        "desc": "Drop images or choose files to begin. Everything stays on this device."
    },
    "status": {
        "original": "Original",
        "unknownSize": "Unknown size",
        "formatLine": "Format: {fmt} | {size}",
        "encrypted": "Obfuscated",
        "encryptedMulti": "Obfuscated {n} times",
        "decrypted": "Deobfuscated",
        "decryptedMulti": "Deobfuscated {n} times"
    },
    "progress": {
        "processing": "Processing {n} images...",
        "saving": "Saving {n} images...",
        "savingSingle": "Saving \"{name}\"...",
        "refreshingThumbs": "Refreshing thumbnails ({cur}/{total})...",
        "parsingZip": "Parsing ZIP file...",
        "addingZip": "Adding {n} images...",
        "preparingZip": "Preparing to pack {n} images...",
        "finishingZip": "Finalizing ZIP file...",
        "importing": "Importing {parts}",
        "partImages": "{n} image(s)",
        "partZips": "{n} ZIP file(s)",
        "barText": "{action} {cur}/{total} ({pct}%)"
    },
    "toast": {
        "selectFirst": "Please select images first",
        "processFailed": "Processing failed",
        "saveFailed": "Save failed",
        "singleDone": "\"{name}\" processed",
        "singleFailed": "\"{name}\" failed to process",
        "singleSaved": "\"{name}\" saved",
        "singleSaveFailed": "\"{name}\" failed to save",
        "busy": "Processing another operation, please wait",
        "allUnsupported": "None of the {n} files are supported",
        "added": "Added {n} image(s)",
        "addedPartial": "Added {n} image(s), {m} file(s) rejected or failed to read",
        "allRejected": "All {n} files were rejected or failed to read",
        "listModeNoThumbs": "List mode shows no thumbnails, nothing to refresh",
        "nothingToRefresh": "No images to refresh",
        "refreshFailed": "Failed to refresh thumbnails",
        "gridMode": "Switched to grid view (thumbnails shown)",
        "listMode": "Switched to list view (no thumbnails, saves memory)",
        "selectToDelete": "Please select images to delete first",
        "processingBusy": "Processing in progress, please wait...",
        "allSucceeded": "All {action} succeeded ({n} image(s))",
        "allFailed": "All {action} failed ({n} image(s))",
        "partial": "{ok} succeeded, {fail} failed"
    },
    "confirm": {
        "migrateCache": "Switching the cache backend will migrate cached data of all {n} images. Continue?\n\nTarget: {label}",
        "clearLocalStorage": "Clear all localStorage data?\n\nThe page will reload to apply default settings."
    },
    "alert": {
        "storageFull": "Storage is full and images cannot be added.\n\nPlease delete some imported images and retry, or import fewer images at once.",
        "storageFailed": "Failed to store image: {msg}",
        "deleteFailed": "Failed to delete image: {msg}",
        "viewerLoadFailed": "Viewer.js resources failed to load\n\nThe basic image viewer will be used instead.\nFor the full experience, check your network connection or local resources and refresh.",
        "popupBlocked": "Please allow pop-ups to view the license information",
        "processingBusy": "Processing in progress, please wait..."
    },
    "error": {
        "unknown": "Unknown error",
        "dataMissing": "Image data not found",
        "webpUnsupported": "WebP is not supported by this browser",
        "originalMissing": "Original image data not found",
        "canvasToBlobNull": "Canvas toBlob returned null (format: {mime})",
        "workerFailed": "Web Worker failed: {msg}",
        "workerMessageFailed": "Web Worker message transfer failed",
        "quotaExceeded": "Storage is full. Please remove some images and retry",
        "storageWriteFailed": "Storage write failed: {msg}",
        "indexedDbNotInit": "IndexedDB not initialized, storage unavailable"
    },
    "settings": {
        "title": "Advanced Settings",
        "qualityTitle": "Image Quality",
        "qualityDesc": "Output quality control for lossy formats such as JPG and WebP",
        "qualityLabel": "Quality",
        "losslessWebp": "Lossless WebP",
        "losslessWebpTooltip": "WebP ignores the quality parameter when enabled",
        "backgroundTitle": "Background Color",
        "backgroundDesc": "Background fill for formats without an alpha channel, such as JPEG and BMP",
        "debugTitle": "Debug",
        "debugDesc": "Log output, storage behavior and image viewer configuration",
        "storageConfig": "Storage Config",
        "viewerJs": "Viewer.js",
        "pickrJs": "Pickr",
        "timer": "Processing Timer",
        "cacheBackend": "Cache Backend",
        "logLevel": "Log Level",
        "clearConfig": "Clear Config",
        "hex": "HEX:",
        "r": "R:",
        "g": "G:",
        "b": "B:"
    },
    "storage": {
        "auto": "Auto",
        "cacheApi": "Cache API",
        "indexeddb": "IndexedDB",
        "unavailable": "Unavailable",
        "indicatorCacheApi": "Currently using Cache API storage (better performance)",
        "indicatorIndexedDb": "Currently using IndexedDB storage",
        "switchTargetAuto": "Auto (neither Cache API nor IndexedDB available)"
    },
    "log": {
        "title": "Logs",
        "clear": "Clear Logs",
        "empty": "No logs",
        "searchEmpty": "No matching logs",
        "searchPlaceholder": "Search logs",
        "timestamp": "Show timestamps",
        "autoscroll": "Auto-scroll",
        "copy": "Copy filtered logs",
        "copied": "Logs copied",
        "copyFailed": "Copy failed",
        "jumpLatest": "Jump to latest",
        "minimize": "Minimize",
        "restoreWindow": "Expand",
        "dock": "Dock to bottom",
        "undock": "Undock",
        "status": "{total} total / {shown} shown",
        "statusTotal": "{total} total",
        "common": {
            "processFailed": "Processing failed: {msg}",
            "saveFailed": "Save failed: {msg}",
            "failed": "Failed: {msg}",
            "addFailed": "Add failed: {msg}",
            "imageNotFound": "Image not found: {id}",
            "initFailed": "Initialization failed: {msg}",
            "imageLoadFailed": "Image failed to load",
            "sourcesFailed": "All sources failed; related features unavailable"
        },
        "batch": "Batch",
        "batchSave": "Batch Save",
        "import": {
            "label": "Image Import",
            "done": "{added} image(s) added, {failed} file(s) failed",
            "arrayBufferFailed": "arrayBuffer read failed, trying FileReader: {msg}",
            "fileReaderFailed": "FileReader also failed, trying createImageBitmap directly: {msg}",
            "convertedToPng": "Image converted to PNG for storage (fallback)",
            "extractFailed": "ZIP extraction failed: {msg}",
            "invalidEntriesSkipped": "Skipped {n} non-image entry(ies) in ZIP",
            "workerFallback": "ZIP Worker failed, falling back to main-thread extraction: {msg}",
            "invalidImageContent": "File content is not a valid image"
        },
        "delete": {
            "label": "Image Delete",
            "deletedSelected": "Deleted {n} selected image(s)",
            "deletedImage": "Deleted: {name}",
            "deleteError": "Operation failed: {msg}"
        },
        "manage": "Image Manage",
        "timer": {
            "label": "Processing Timer",
            "summary": "{op}processed {n} image(s) in {time}"
        },
        "storage": {
            "label": "Storage Adapter",
            "usingCacheApi": "Using Cache API",
            "usingIndexedDb": "Using IndexedDB",
            "cacheApiUnavailable": "Cache API unavailable, switching to IndexedDB",
            "indexedDbUnavailable": "IndexedDB unavailable, switching to Cache API",
            "cacheApiDegraded": "Cache API unavailable, falling back to IndexedDB: {msg}",
            "indexedDbFailed": "IndexedDB unavailable: {msg}",
            "allBackendsUnavailable": "No storage backend available; image processing cannot be cached",
            "cacheBackendSwitched": "Cache backend switched to: {label}",
            "switchFailed": "Switch failed: {msg}",
            "actualBackend": "actually using {backend}",
            "switchFailedDataLost": "Switch to {target} failed, {n} cached item(s) lost",
            "migrated": "Migrated {n} cached item(s){extra}",
            "migratedFailedPart": ", {n} failed",
            "migrationReadFailed": "Failed to read old backend cache: {msg}",
            "migrationReadSkipped": "{n} cached item(s) could not be read and will not be migrated",
            "migrationAllFailed": "Data migration failed entirely: {n} item(s) could not be written to the new backend",
            "cacheApiRecreateFailed": "Cache API rebuild failed: {msg}",
            "cacheApiRebuildFellBack": "Fell back to IndexedDB and cleared: {msg}",
            "indexedDbFallbackFailed": "IndexedDB fallback failed: {msg}",
            "clearNoBackend": "No backend available, cannot run cleanup",
            "deleteNoBackend": "No backend available when deleting image {id}; cache residue may remain",
            "readTimeout": "Storage read timeout"
        },
        "localStorage": {
            "label": "localStorage",
            "cleared": "All data cleared"
        },
        "zip": {
            "label": "ZIP",
            "unavailable": "fflate not loaded; packing unavailable",
            "failed": "Packing failed: {msg}",
            "createFailed": "Creation failed: {msg}",
            "notLoaded": "fflate not loaded; cannot extract {name}",
            "timeout": "fflate load timeout ({sec}s)",
            "internalError": "fflate internal error: AsyncZipDeflate ondata callback not set"
        },
        "thumbnail": {
            "label": "Thumbnail",
            "drawFailed": "Drawing failed: {msg}",
            "updateFailed": "Update failed: {msg}",
            "loadFailed": "Load failed: {name} - {msg}"
        },
        "thumbs": {
            "label": "Thumbnail Refresh",
            "blobMissing": "Blob data not found",
            "done": "{ok} succeeded, {fail} failed",
            "processError": "Processing error: {msg}",
            "failedDetail": "Failure details: {name} - {msg}"
        },
        "viewer": {
            "label": "Viewer.js",
            "getImageDataFailed": "Could not get image data: {id}",
            "getBlobFailed": "Failed to get image Blob: {msg}",
            "galleryCreateFailed": "Failed to create gallery container: {msg}",
            "initError": "Error during initialization: {msg}",
            "destroyError": "Failed to destroy instance: {msg}",
            "loadFailedDetail": "Resources failed to load",
            "loadTimeout": "Load timeout ({sec}s)",
            "previewRefreshFailed": "Failed to refresh current preview: {msg}",
            "usingLocalFallback": "{type} resources fell back to local assets",
            "imageDataMissing": "Image data not found",
            "imageAlt": "Image {n}",
            "imageLoadTimeout": "Image load timeout ({n}s)",
            "imageGetException": "Image fetch exception: {msg}",
            "loadedImages": "{n} image(s) loaded",
            "loadedImagesPartial": "{n} image(s) loaded, {ids} failed",
            "currentImageNotLoaded": "Current image is not fully loaded yet",
            "targetImageNotFound": "Target image not found in DOM: {id}"
        },
        "basicViewer": {
            "label": "Basic Viewer",
            "releaseBlobUrlFailed": "Failed to release Blob URL: {msg}"
        },
        "color": {
            "label": "Color Picker",
            "pickrNotLoaded": "Pickr not loaded"
        },
        "canvas": {
            "label": "Canvas Pool",
            "discarded": "Discarding malformed cached canvas ({w}x{h}), rebuilt {key}"
        },
        "curveCache": {
            "label": "Curve Cache",
            "stats": "Hit rate {hitRate}% ({hits}/{q}) | entries {size}/{max} | frequency {minF}~{maxF} | evictions {evictions} | accesses {access}"
        },
        "webp": {
            "label": "WebP Support Check",
            "result": "Result: {result}",
            "yes": "supported",
            "no": "not supported"
        },
        "worker": {
            "label": "Worker Pool",
            "unavailable": "Unavailable; falling back to sync processing: {msg}",
            "unavailableSerial": "Unavailable; falling back to serial processing",
            "poolExhausted": "Threads exhausted"
        },
        "serviceWorker": {
            "label": "Service Worker",
            "registered": "Registered: {scope}",
            "registerFailed": "Registration failed: {msg}"
        },
        "overlay": {
            "label": "Overlay",
            "cleaned": "Cleaned {n} leftover item(s)",
            "cleanFailed": "Cleanup failed: {msg}"
        },
        "runtime": {
            "label": "Runtime Error",
            "uncaught": "Uncaught error: {msg}",
            "unhandledRejection": "Unhandled Promise rejection: {msg}"
        },
        "console": "Console"
    },
    "view": {
        "switchTitle": "Toggle view",
        "refreshTitle": "Refresh list",
        "loading": "Loading…",
        "clickToPreview": "Click to preview image"
    },
    "i18n": {
        "label": "Language",
        "getTemplate": "Get Reference Language File",
        "importBtn": "Import language file",
        "removeBtn": "Remove current language",
        "hint": "Pick a built-in language or import a custom .json language file (see i18n/template.json)",
        "imported": "Language \"{name}\" imported",
        "replaceConfirm": "A custom language named \"{name}\" already exists. Overwrite it?",
        "invalidFile": "Could not parse language file: {msg}",
        "reservedId": "Language id \"{id}\" is reserved by a built-in language. Change [meta] id",
        "missingMeta": "Language file is missing a [meta] section or name field",
        "removeConfirm": "Remove custom language \"{name}\"?"
    },
    "license": {
        "title": "Open Source Licenses",
        "backToGallery": "Back to Gallery",
        "pageTitle": "Open Source Licenses - Image Obfuscation Tool",
        "toolDesc": "A lightweight pure-frontend image obfuscation/deobfuscation tool based on Hilbert curves",
        "viewerDesc": "JavaScript image viewer",
        "fflateDesc": "Tiny 8kB library with high-performance compression",
        "pickrDesc": "Lightweight, embeddable JavaScript color picker",
        "faviconTitle": "Favicon Assets",
        "faviconDesc": "The root favicon.svg and favicon/PWA assets under img/icons/favicon/ (excluding source code), licensed under CC BY-NC-SA 4.0",
        "fullMpl": "Full MPL 2.0 License",
        "viewFull": "View full license",
        "ccViewFull": "View the full CC BY-NC-SA 4.0 license",
        "loadFailed": "Failed to load license file"
    },
    "zip": {
        "fileNamePrefix": "obfuscated-images",
        "noImages": "No supported image formats found in the ZIP file",
        "added": "Added {n} image(s) from ZIP{extra}",
        "addedFailedPart": ", {n} file(s) failed",
        "extractFailed": "ZIP extraction failed: {msg}",
        "packUnavailable": "ZIP packing unavailable (fflate library not loaded)",
        "streamError": "ZIP stream write error, packing aborted",
        "noImagesToPack": "Packing failed, no images available",
        "packDone": "Packing done, downloaded {n} image(s){extra}",
        "packFailedPart": ", {n} failed",
        "createFailed": "ZIP creation failed: {msg}"
    }
}
`};
