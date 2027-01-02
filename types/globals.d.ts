// 跨文件全局声明（仅供 tsc --checkJs 使用，不参与构建、不会改变运行时行为）
// js/ 下的经典脚本共享全局作用域：一部分函数直接声明在顶层，另一部分由
// i18n.js / cdn.js 等 IIFE 挂到 window（或 globalThis）上。这里把被其他文件
// 引用的全局名称补成声明，tsc 才能在逐个文件之外理解跨文件调用。

declare function t(key: string, params?: Record<string, unknown>): string;

// 日志函数在 cdn.js 中是控制台存根，在 logger.js 中被重新赋值为接管后的实现。
declare var logLog: (...args: unknown[]) => void;
declare var logDebug: (fileName: unknown, reason: unknown, metadata?: unknown) => void;
declare var logInfo: (fileName: unknown, reason: unknown, metadata?: unknown) => void;
declare var logWarn: (fileName: unknown, reason: unknown, metadata?: unknown) => void;
declare var logError: (fileName: unknown, reason: unknown, metadata?: unknown) => void;

// 小图曲线的紧凑编码：2 bit/步 + 稀疏异常表，Worker 内再还原为 Uint32Array。
interface PackedCurve {
    format?: 'packed';
    packed: Uint8Array;
    exceptions: number[];
    first: number;
    width: number;
    height: number;
    totalPixels: number;
}

// 大尺寸曲线的模板命令缓存：模板字典用 2bit 局部方向码保存，
// Worker 消费前先按命令还原成完整 Uint32Array，置换热路径与 2bit 格式完全相同。
interface TemplateCurve {
    format: 'template';
    width: number;
    height: number;
    totalPixels: number;
    origins: Int32Array;
    commandLengths: Uint32Array;
    templateIds: Int16Array;
    stepCodes: Uint8Array;
    templateFirst: Int32Array;
    templateLengths: Uint32Array;
    templateCodeOffsets: Uint32Array;
    templateCodes: Uint8Array;
    templateExceptionOffsets: Uint32Array;
    templateExceptions: Int32Array;
}

type CurveData = PackedCurve | TemplateCurve;

// 曲线异步获取（js/core/hilbert.js）：同尺寸请求复用，Worker 失败时同步回退。
declare function getCachedCurveAsync(width: number, height: number): Promise<{ curve: CurveData; offset: number }>;
declare function getCachedCurve(width: number, height: number): { curve: Uint32Array; offset: number };
declare function prewarmCurvesForImages(
    imageList: Array<{ width: number; height: number }>,
    onProgress?: (completed: number, total: number) => void
): Promise<{ total: number; completed: number; failed: number }>;

// 处理线程数设置（js/core/processor.js）：数值包含主线程，Worker 数 = 值 - 1。
declare function getDefaultThreadCount(): number;
declare function normalizeThreadCount(value: number | string | null | undefined): number;
declare function setThreadCount(value: number | string | null | undefined): number;
declare function getWorkerThreadCount(): number;
declare function refreshWorkerPoolForThreadCount(): void;

// 自定义数字步进按钮（js/utils/dom.js）。
declare function initNumberStepper(input: HTMLInputElement): void;

// 图标标记/元素（js/utils/dom.js）：单文件构建下为内联 SVG，其余沿用 CSS mask 图标。
declare function getIconHtml(name: string): string;
declare function createIconElement(name: string): Element;

interface I18nLanguage {
    id: string;
    name: string;
    author: string;
    lang?: string;
    builtin: boolean;
}

interface I18nCustomLanguage {
    id: string;
    name: string;
    author: string;
    json: string;
}

interface I18nFonts {
    ui?: string[];
    mono?: string[];
}

interface I18nApi {
    dict: Record<string, string>;
    fallbackDict: Record<string, string>;
    langId: string;
    locale: string;
    fonts: I18nFonts | null;
    languages: I18nLanguage[];
    customLangs: I18nCustomLanguage[];
    _ready: Promise<unknown> | null;
    _warnedKeys: Set<string>;

    t: typeof t;
    init: () => Promise<unknown> | null;
    applyLanguage: () => void;
    setLanguage: (id: string, persist?: boolean) => Promise<void>;
    importLanguages: (files: File[]) => Promise<void>;
    removeLanguage: (id: string) => Promise<void>;
    getCurrentName: () => string;
    getReferenceJson: () => Promise<string>;
}

declare var I18n: I18nApi;

type BrowserCapabilityName = 'base' | 'curve' | 'offscreen' | 'zip' | 'webp' | 'cacheApi' | 'indexedDb';
type BrowserCapabilityState = 'unknown' | 'ok' | 'unavailable';

interface BrowserSupportApi {
    canTry(name: BrowserCapabilityName): boolean;
    isAvailable(name: BrowserCapabilityName): boolean;
    markAvailable(name: BrowserCapabilityName): void;
    setAvailability(name: BrowserCapabilityName, available: boolean): void;
    disable(name: BrowserCapabilityName): void;
    registerProbe(name: BrowserCapabilityName, probe: () => Promise<boolean>): void;
    startPreflight(): Promise<void>;
    getState(name: BrowserCapabilityName): BrowserCapabilityState;
    detectStorageApis(): { cacheApi: boolean; indexedDb: boolean };
    checkWebP(): Promise<boolean>;
    probeWorker(source: string, message: unknown, timeoutMs?: number): Promise<any>;
}

// js/utils/browser-support.js 统一记录浏览器能力预检与运行期回退状态。
declare var BrowserSupport: BrowserSupportApi;

interface DesktopImportEntry {
    token: string;
    /** Rust 会话图片记录 ID；仅图片条目非空。 */
    imageId: string;
    name: string;
    size: number;
    mime: string;
    kind: 'image' | 'archive' | 'other';
    header: number[];
}

// js/platform/windows/bridge.js：仅在 Windows Tauri 构建注入 __TAURI__ 与平台标识时启用原生文件流程。
interface WindowsBridgeApi {
    isWindows: boolean;
    init(): Promise<void>;
    importPaths(paths: string[]): Promise<void>;
    pickAndImport(): Promise<void>;
    prepareImageReference(id: string, file: File): Promise<AppImageData>;
    readStorageKey(key: string): Promise<ArrayBuffer | null>;
    getOriginalStamps(imageIds: string[]): Promise<Record<string, string | null>>;
    openExternal(url: string): Promise<void>;
    setWindowTheme(theme: 'light' | 'dark' | 'system', background: string, foreground: string, border: string): Promise<void>;
    setWindowTitle(title: string): Promise<void>;
    writeTemp(key: string, blob: Blob): Promise<void>;
    deleteStorageKey(key: string): Promise<void>;
    deleteImage(imageId: string): Promise<void>;
    confirmAction(message: string): Promise<boolean>;
    clearSession(): Promise<void>;
    getSessionUsage(): Promise<{ bytes: number; files: number }>;
    saveImagesAsZip(format: string): Promise<void>;
    saveBlob(blob: Blob, fileName: string): Promise<boolean>;
    beginImageSaveBatch(targetCount: number): Promise<boolean>;
    endImageSaveBatch(): Promise<void>;
}

// js/platform/android/bridge.js：Android 构建使用系统 SAF 文件选择/保存接口。
interface AndroidBridgeApi {
    isAndroid: boolean;
    init(): void;
    pickAndImport(): Promise<void>;
    saveBlob(blob: Blob, fileName: string): Promise<boolean>;
    confirmAction(message: string): Promise<boolean>;
    openExternal(url: string): Promise<void>;
}

// js/ui/custom-select.js：所有端统一使用的自绘下拉菜单。
interface CustomSelectApi {
    isOpen(): boolean;
    close(): boolean;
}

// 图片元数据对象：prepareImageData 创建，images 数组以及处理 / 展示函数共享。
interface AppImageData {
    id: string;
    name: string;
    originalName: string;
    scrambleLevel: number;
    size: number;
    width: number;
    height: number;
    format: string;
    blobUrl?: string;
    url?: string;
    domCache?: {
        sizeRow: Element | null;
        fileSize: Element | null;
        statusBadge: Element | null;
        actions: Element;
        sizeRowHtml?: string;
        fileSizeText?: string;
        actionsLang?: string;
    };
}

// 运行时由 cdn.js（或单文件构建的内联资源）注入的第三方库；项目只用到其中少量 API。
declare const fflate: any;
declare const Pickr: any;
declare const Viewer: any;

// js/ui/custom-select.js：所有端统一使用的自绘下拉菜单。
interface CustomSelectApi {
    isOpen(): boolean;
    close(): boolean;
}

interface Window {
    // 第三方资源加载状态（js/cdn.js、js/app.js 等共享）
    viewerResources: any;
    pickrResources: any;
    fflateResources: any;
    viewerLoadPromise: Promise<unknown> | null;
    Viewer: any;
    Pickr: any;
    I18n: I18nApi;

    // 单文件构建注入的标记
    __SINGLE_FILE__?: boolean;
    __INLINE_ASSETS__?: Record<string, any>;

    // Tauri 2 的 withGlobalTauri 注入对象；网页端为 undefined
    __TAURI__?: {
        core?: { invoke: Function };
        event?: { listen: (event: string, handler: (event: { payload: any }) => void) => Promise<Function> };
        app?: {
            onBackButtonPress?: (
                handler: (payload: { canGoBack: boolean }) => void
            ) => Promise<{ unregister: () => Promise<void> }>;
        };
    };
    /** Windows 端只读本机媒体服务基础地址；普通浏览器和其它平台中不存在。 */
    __WINDOWS_MEDIA_BASE__?: string;
    /** Windows 启动时注入的配置快照；config_shim.js 读取后删除。 */
    __WINDOWS_INITIAL_CONFIG__?: Record<string, string>;
    /** Tauri 启动时注入的平台标识；普通浏览器中不存在。 */
    __APP_PLATFORM__?: 'windows' | 'android';
    /** Windows 配置桥暴露的同步写入入口。 */
    __windowsConfigStorage?: { flush: () => Promise<boolean> };
    WindowsBridge: WindowsBridgeApi;
    AndroidBridge: AndroidBridgeApi;
    CustomSelect?: CustomSelectApi;

    // 由 js/ui/*.js 挂到 window 上的 UI 入口
    LogWindow: any;
    UI: any;
    hideLicenseView: any;
    invalidateCardGridCache: any;
    pauseImageListObserver: any;
    resumeImageListObserver: any;

    // 旧版浏览器（及部分 Chromium 版本）在 paste 事件之外的兼容回退
    clipboardData?: { getData: (format: string) => string };
}

// 挂在 DOM 节点上的应用自定义字段（progress.js / dom.js）
interface HTMLElement {
    _touchDismissListener?: ((e: TouchEvent) => void) | null;
    _progressEls?: { text: Text; fill: HTMLElement } | null;
}

// sw.js 运行在 Service Worker 全局作用域；这里只补出它实际用到的 API。
interface ExtendableEvent extends Event {
    waitUntil(promise: Promise<unknown>): void;
}

interface FetchEvent extends ExtendableEvent {
    readonly request: Request;
    respondWith(response: Response | Promise<Response>): void;
}

interface WindowEventMap {
    install: ExtendableEvent;
    activate: ExtendableEvent;
    fetch: FetchEvent;
}

interface Window {
    clients: { claim(): Promise<void> };
    skipWaiting(): Promise<void>;
}
