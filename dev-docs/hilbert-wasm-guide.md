# 希尔伯特曲线 WASM 加速：评估与参考实现（2026-12 修订）

> **适用分支**：`dev`（模块化架构）
> **上一版**：2026-06，面向 `index.html` 单体版，代码已不存在
> **本次修订**：把"预估 10–15× 提升"换成了实测数据，结论从"强烈建议"变成"不建议"

---

## 一、结论：不值得做

我把指南里的 Rust 代码真正编译出来（16.8 KB wasm），在本机跑完对比：

| 尺寸 | 纯 JS 曲线+gather | WASM 曲线+gather（含拷回） | 差异 |
| --- | --- | --- | --- |
| 1080p | 53.6 ms | 47.0 ms | 省 6.6 ms（12%） |
| 4K | 211.7 ms | 213.5 ms | **反而慢 1.8 ms** |

而这几项开销**每个分辨率只发生一次**（`getCachedCurve` 有 LFU 缓存，命中后为 0）。同一尺寸处理第二张图开始，收益就是零。

**旧稿的 10–15× 为什么不成立**

1. **曲线只算一次**，不是每张图都算；缓存上限 20 个尺寸，日常使用基本一次到尾。
2. **置换是内存带宽瓶颈**。4K 每张图 31.6 MB 随机读 + 31.6 MB 顺序写，实测 43.9 ms，约 1.4 GB/s——这就是随机读打满内存带宽的速度。WASM 没有硬件 gather 指令，写出来还是标量 load × N，帮不上。
3. **跨边界拷贝吃掉所有收益**。要让 WASM 置换，必须把像素写进线性内存、算完再拷回，多出两趟 30+ MB 拷贝。上表 4K 那 13.6 ms 就是把结果拷回 JS 堆的成本——它正好抵消了计算端的优势。
4. **JS 引擎已经足够快**。这种带分支的栈式算法，V8 的 JIT 编译结果和 LLVM 出来的 wasm 差距在 5% 上下。SIMD 也向量化不了这段控制流密集的代码（实测开 `+simd128` 后曲线只快 5%）。

**所以本稿的定位变了**：不再是一份"照着做就能提速"的指南，而是一份**验证记录 + 可编译的参考实现**。留着的价值是：想再试 SIMD 思路时不必从零写，代码已验证可编译、曲线逐元素一致。

---

## 二、实测数据

### 1. 环境与方法

- 环境：Android 手机，proot Ubuntu 24.04，**Node v24.22.1**（单线程），未在浏览器里复测
- Rust：`rustc 1.100.1 (2026-11-25)`，`--release`，`opt-level="z"`、`lto`、`codegen-units=1`、`target-feature=+simd128`
- 方法：每个用例预热 3 次，再跑 9 次取中位数
- 曲线：`hilbert2D`（JS）对比 `gen_curve_into`（WASM），7 组尺寸（`1x1`、`3x2`、`17x5`、`64x64`、`100x37`、`1920x1080`、`3840x2160`）**逐元素完全一致**
- 产物：`hilbert_simd128.wasm` = **16.8 KB**

### 2. 分环节耗时

| 环节 | 1080p JS | 1080p WASM | 4K JS | 4K WASM |
| --- | --- | --- | --- | --- |
| 曲线生成 | 42.7 ms | 37.8 ms | 174.6 ms | 166.0 ms |
| 两张 gather 表构建 | 10.9 ms | 7.0 ms | 37.1 ms | 33.9 ms |
| WASM 结果拷回 JS 堆 | — | 2.2 ms | — | 13.6 ms |
| **合计（一次性）** | **53.6 ms** | **47.0 ms** | **211.7 ms** | **213.5 ms** |

> 注意 gather 构建的耗时比旧稿（以及我第一次粗测）低，因为这里单独计时、缓存是热的。4K 那组 WASM 合计变慢，纯粹是被 `slice()` 拷贝拖累。

### 3. 每张图的置换（与 WASM 无关）

| 环节 | 1080p | 4K | 说明 |
| --- | --- | --- | --- |
| `dst[j] = src[gather[j]]` | （按像素折算约 11 ms） | 43.9 ms | 31.6 MB 读 + 31.6 MB 写，随机读主导 |
| PNG 编码 | 未测 | 未测 | 用 `canvasToBlobPromise`，浏览器实测更有意义 |

> 在浏览器里补测最快的方式：在 `processOneImageConcurrent` 里打点，分别记录 `getCachedCurve`、`pool.process`、`canvasToBlobPromise` 三段耗时。先确认"编码"是不是大头。

---

## 三、当前架构速查（写集成代码前必读）

| 位置 | 关键内容 |
| --- | --- |
| `js/core/hilbert.js` | `hilbert2D(w,h)` → `Uint32Array`；`getCachedCurve(w,h)` → `{gatherEncrypt, gatherDecrypt}`，**同步**返回，LFU-Aging 缓存上限 20 |
| `js/core/processor.js` | `WorkerPool`（`hardwareConcurrency-1`）、`PIXEL_WORKER_CODE`、`processSingleImage`（串行降级）、`processOneImageConcurrent`、`processBatchConcurrent` |
| 映射形式 | `dst[j] = src[gather[j]]`，混淆用 `gatherEncrypt`，还原用 `gatherDecrypt` |
| 调用点 | `getCachedCurve` 只被 `processor.js` 的两处调用（约 245 / 306 行） |
| 构建 | `vite.config.js` → `dist/static`；`scripts/build-single.mjs` 内联成单文件 |
| 脚本加载 | `index.html` 里按顺序的经典 `<script>`，共享全局作用域 |

**兼容性红线**：`gen_curve_into` 必须与 `hilbert2D` 逐元素一致，否则用旧版混淆过的图无法还原。本稿实现已在 7 组尺寸上验证通过。

---

## 四、旧稿失效点对照

| # | 旧稿描述 | 现状 | 影响 |
| --- | --- | --- | --- |
| 1 | `curve` + `shiftedCurve`（scatter） | `gatherEncrypt` + `gatherDecrypt`（gather） | 旧 `permute` 参数语义对不上 |
| 2 | `getCachedCurve` 要改成 async | 同步返回 `{gatherEncrypt, gatherDecrypt}` | 异步化会波及两处调用；本稿用"预热 + 同步分支"避开 |
| 3 | 单例 `getWorker()` | Worker **池**，并发 = 池大小 × 2 | 旧调用不存在 |
| 4 | 改 `index.html` 里的脚本 | `js/` 下 23 个文件，`index.html` 只有加载清单 | 旧步骤无从下手 |
| 5 | 每次处理都生成曲线 | 按分辨率缓存，命中 0 开销 | 收益被高估一个量级 |
| 6 | 内联 `Uint8Array` 是可选 | 单文件是主发行形态，必须内联 | 内联变必需 |
| 7 | 需 Rust 1.68+（称 `std::arch::wasm32` 于 1.68 稳定） | 模块 **1.33** 稳定；SIMD 内建函数 **1.54** 稳定 | 门槛写高了，无害 |
| 8 | 4K 曲线 126 ms / 置换 48 ms（无来源） | 实测 174.6 ms / 43.9 ms | 旧数字偏乐观 |
| 9 | `alloc` 用 `with_capacity` + `set_len` | 对未初始化 `u32` 调 `set_len` 是 UB | 新实现用裸 `alloc` + `ptr::write` |
| 10 | 栈用固定长度 `vec![]` 后直接下标写 | JS 版是"预分配 + 动态扩容"，Rust 版会越界 panic | 新实现用 `push` / `extend_from_slice` |
| 11 | `#[no_mangle]` | edition 2024 起必须 `#[unsafe(no_mangle)]`；1.82+ 支持 | 已改 |
| 12 | 体积"~18 KB"与"2.5 KB"自相矛盾 | 实测 **16.8 KB**（std + 上述 profile） | 已统一为实测值 |

---

## 五、参考实现（已验证可编译）

### 1. 目录

Rust 源码放 `wasm/hilbert-simd/`，**不要放 `assets/`**——`assets/` 在 `.gitignore` 里，是 `pnpm sync-assets` 的生成目录。

```
wasm/hilbert-simd/
├── Cargo.toml
├── .cargo/config.toml
└── src/lib.rs
```

### 2. `Cargo.toml`

```toml
[package]
name = "hilbert-simd128"
version = "1.1.0"
edition = "2021"
description = "希尔伯特曲线 + gather 表生成（wasm32）"

[lib]
crate-type = ["cdylib"]

[profile.release]
opt-level = "z"
lto = true
panic = "abort"
strip = true
codegen-units = 1
```

### 3. `.cargo/config.toml`

```toml
[target.wasm32-unknown-unknown]
rustflags = ["-C", "target-feature=+simd128"]
```

> 实测开与不开 SIMD 对这段代码只差约 5%——控制流太密，LLVM 向量化不了。保留只是无害。

### 4. `src/lib.rs`

```rust
//! 希尔伯特曲线引擎（wasm32-unknown-unknown / stable Rust）
//!
//! 导出：
//!   alloc(n)                       分配 n 个 u32（未初始化）
//!   free_buf(p, n)                 释放
//!   gen_curve_into(w, h, out)      将曲线写入 out，返回像素数；失败返回 0
//!   build_gather(curve, n, off, enc, dec)  由曲线生成两张 gather 表
//!
//! 兼容性要求：gen_curve_into 的结果必须与 js/core/hilbert.js 的 hilbert2D
//! 逐元素一致，否则历史混淆图无法还原。

use std::alloc::{alloc as heap_alloc, dealloc, Layout};
use std::ptr;

fn layout(n: usize) -> Layout {
    Layout::array::<u32>(n).expect("u32 layout overflow")
}

/// 分配 n 个 u32 的未初始化缓冲区。调用方必须先写后读。
#[unsafe(no_mangle)]
pub extern "C" fn alloc(count: usize) -> *mut u32 {
    if count == 0 {
        return ptr::NonNull::<u32>::dangling().as_ptr();
    }
    unsafe { heap_alloc(layout(count)) as *mut u32 }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn free_buf(ptr: *mut u32, count: usize) {
    if !ptr.is_null() && count > 0 {
        dealloc(ptr as *mut u8, layout(count));
    }
}

/// 把 width×height 的希尔伯特曲线写进 out，返回写入的像素数（失败为 0）。
///
/// 与 JS 版保持同一套栈式细分逻辑：弹出 6 元组 (x0,y0,dx1,dy1,dx2,dy2)，
/// 叶子节点顺序写出索引，内部节点压入 2 或 3 个子区间。
#[unsafe(no_mangle)]
pub unsafe extern "C" fn gen_curve_into(width: u32, height: u32, out: *mut u32) -> u32 {
    let (w, h) = (width as i32, height as i32);
    if w <= 0 || h <= 0 {
        return 0;
    }
    let total = (w as usize) * (h as usize);
    let mut idx = 0usize;

    let mut stack: Vec<i32> = Vec::with_capacity(48);
    if w >= h {
        stack.extend_from_slice(&[0, 0, w, 0, 0, h]);
    } else {
        stack.extend_from_slice(&[0, 0, 0, h, w, 0]);
    }

    while stack.len() >= 6 {
        let base = stack.len() - 6;
        let (x0, y0) = (stack[base], stack[base + 1]);
        let (dx1, dy1) = (stack[base + 2], stack[base + 3]);
        let (dx2, dy2) = (stack[base + 4], stack[base + 5]);
        stack.truncate(base);

        let cell_w = dx1.abs() + dy1.abs();
        let cell_h = dx2.abs() + dy2.abs();
        let (sx1, sy1) = (dx1.signum(), dy1.signum());
        let (sx2, sy2) = (dx2.signum(), dy2.signum());

        // 退化成一维：按步长顺序写出
        if cell_h == 1 || cell_w == 1 {
            let (step, len) = if cell_h == 1 {
                (sx1 + sy1 * w, cell_w)
            } else {
                (sx2 + sy2 * w, cell_h)
            };
            let mut p = y0 * w + x0;
            for _ in 0..len {
                if idx >= total {
                    return 0;
                }
                ptr::write(out.add(idx), p as u32);
                idx += 1;
                p += step;
            }
            continue;
        }

        let (mut hx1, mut hy1) = (dx1 >> 1, dy1 >> 1);
        let (mut hx2, mut hy2) = (dx2 >> 1, dy2 >> 1);
        let half_w = (hx1 + hy1).abs();
        let half_h = (hx2 + hy2).abs();

        if 2 * cell_w > 3 * cell_h {
            if (half_w & 1) != 0 && cell_w > 2 {
                hx1 += sx1;
                hy1 += sy1;
            }
            stack.extend_from_slice(&[x0 + hx1, y0 + hy1, dx1 - hx1, dy1 - hy1, dx2, dy2]);
            stack.extend_from_slice(&[x0, y0, hx1, hy1, dx2, dy2]);
        } else {
            if (half_h & 1) != 0 && cell_h > 2 {
                hx2 += sx2;
                hy2 += sy2;
            }
            stack.extend_from_slice(&[
                x0 + (dx1 - sx1) + (hx2 - sx2),
                y0 + (dy1 - sy1) + (hy2 - sy2),
                -hx2,
                -hy2,
                -(dx1 - hx1),
                -(dy1 - hy1),
            ]);
            stack.extend_from_slice(&[x0 + hx2, y0 + hy2, dx1, dy1, dx2 - hx2, dy2 - hy2]);
            stack.extend_from_slice(&[x0, y0, hx2, hy2, hx1, hy1]);
        }
    }

    if idx != total {
        return 0;
    }
    total as u32
}

/// gather 表：与 js/core/hilbert.js 中 getCachedCurve 的循环逐元素等价。
///   dec[curve[i]] = curve[(i + off) % n]
///   enc[curve[i]] = curve[(i - off + n) % n]
#[unsafe(no_mangle)]
pub unsafe extern "C" fn build_gather(
    curve: *const u32,
    total: u32,
    offset: u32,
    enc: *mut u32,
    dec: *mut u32,
) {
    let n = total as usize;
    if n == 0 {
        return;
    }
    let off = (offset as usize) % n;
    for i in 0..n {
        let j = ptr::read(curve.add(i)) as usize;
        if j >= n {
            continue; // 防御：非法索引不写，调用方用长度校验兜底
        }
        let mut k_dec = i + off;
        if k_dec >= n {
            k_dec -= n;
        }
        let mut k_enc = i + n - off;
        if k_enc >= n {
            k_enc -= n;
        }
        ptr::write(dec.add(j), ptr::read(curve.add(k_dec)));
        ptr::write(enc.add(j), ptr::read(curve.add(k_enc)));
    }
}
```

**验证记录**：以上代码原文编译通过（`cargo build --release --target wasm32-unknown-unknown`，0.96 s，无 warning），产物 16.8 KB，导出的函数为 `alloc / free_buf / gen_curve_into / build_gather`（外加 `memory`）。

---

## 六、构建（若真要接入）

### 1. `scripts/build-wasm.mjs`

编译后把 `.wasm` 转成 base64 常量，交给现有构建链内联。多文件与单文件用同一份字节，绕开 `fetch`、MIME、`file://` 这些坑。

```js
// 用法：node scripts/build-wasm.mjs
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CRATE = path.join(ROOT, 'wasm/hilbert-simd');
const WASM = path.join(CRATE, 'target/wasm32-unknown-unknown/release/hilbert_simd128.wasm');
const OUT = path.join(ROOT, 'js/core/hilbert-wasm-bytes.js');

execFileSync('cargo', ['build', '--release', '--target', 'wasm32-unknown-unknown'], {
    cwd: CRATE,
    stdio: 'inherit',
});

const bytes = fs.readFileSync(WASM);
const b64 = bytes.toString('base64');
fs.writeFileSync(
    OUT,
    '// 由 scripts/build-wasm.mjs 生成，请勿手工修改\n' +
        `var HILBERT_WASM_BASE64 = '${b64}';\n`
);
console.log(
    `[wasm] ${(bytes.length / 1024).toFixed(1)} KB → ${path.relative(ROOT, OUT)}` +
        `（base64 ${(b64.length / 1024).toFixed(1)} KB）`
);
```

### 2. 体积账

16.8 KB wasm → 22.4 KB base64，加进现在 317 KB 的单文件约 +7%。这不是问题，问题是它换不来相应收益。

### 3. 生成物是否入库

建议**提交** `wasm/hilbert-simd/` 与生成的 `js/core/hilbert-wasm-bytes.js`。CI 装 Rust 要多一两分钟，而生成物只有 22 KB。若坚持不入库，就在 CI 里加 `dtolnay/rust-toolchain` + `rustup target add wasm32-unknown-unknown`。

---

## 七、前端集成（只有决定做时才需要）

### 1. `js/core/hilbert-wasm.js`（排在 `hilbert.js` 之前加载）

```js
// 希尔伯特 WASM 引擎加载器（经典脚本，全局作用域，与项目风格一致）
var hilbertWasm = { ready: false, failed: false, mod: null, mem: null };

function base64ToBytes(b64) {
    var bin = atob(b64);
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
}

function initHilbertWasm() {
    if (hilbertWasm.ready || hilbertWasm.failed) return Promise.resolve(hilbertWasm.ready);
    if (typeof HILBERT_WASM_BASE64 !== 'string' || !HILBERT_WASM_BASE64) {
        hilbertWasm.failed = true;
        return Promise.resolve(false);
    }
    return WebAssembly.instantiate(base64ToBytes(HILBERT_WASM_BASE64), {})
        .then(function (res) {
            hilbertWasm.mod = res.instance.exports;
            hilbertWasm.mem = res.instance.exports.memory;
            hilbertWasm.ready = true;
            return true;
        })
        .catch(function (err) {
            hilbertWasm.failed = true;
            logWarn(t('log.category.image'), 'WASM 初始化失败，回退纯 JS：' + err.message);
            return false;
        });
}
```

在 `js/app.js` 初始化末尾预热（不阻塞首屏）：

```js
setTimeout(function () { initHilbertWasm(); }, 0);
```

### 2. 改 `getCachedCurve`

保持**同步**签名，内部按 `hilbertWasm.ready` 二选一——两处调用点一行都不用改。

```js
function buildGathersWithWasm(width, height, total) {
    var e = hilbertWasm.mod;
    var curvePtr = e.alloc(total);
    var written = e.gen_curve_into(width, height, curvePtr);
    if (written !== total) {
        e.free_buf(curvePtr, total);
        return null;
    }
    var encPtr = e.alloc(total);
    var decPtr = e.alloc(total);
    var offset = Math.round((Math.sqrt(5) - 1) / 2 * total);
    e.build_gather(curvePtr, total, offset, encPtr, decPtr);

    // 立即拷贝出 WASM 内存：后续内存增长会让视图失效
    var tables = {
        gatherEncrypt: new Uint32Array(hilbertWasm.mem.buffer, encPtr, total).slice(),
        gatherDecrypt: new Uint32Array(hilbertWasm.mem.buffer, decPtr, total).slice(),
    };
    e.free_buf(curvePtr, total);
    e.free_buf(encPtr, total);
    e.free_buf(decPtr, total);
    return tables;
}
```

在 `getCachedCurve` 的缓存未命中分支里：

```js
var tables = hilbertWasm.ready ? buildGathersWithWasm(width, height, total) : null;

if (!tables) {
    // 原有纯 JS 路径，原样保留
    var curve = hilbert2D(width, height);
    var offset = Math.round((Math.sqrt(5) - 1) / 2 * total);
    var gatherEncrypt = new Uint32Array(total);
    var gatherDecrypt = new Uint32Array(total);
    for (var i = 0; i < total; i++) {
        var j = curve[i];
        var kDec = i + offset;
        if (kDec >= total) kDec -= total;
        gatherDecrypt[j] = curve[kDec];
        var kEnc = i - offset;
        if (kEnc < 0) kEnc += total;
        gatherEncrypt[j] = curve[kEnc];
    }
    tables = { gatherEncrypt: gatherEncrypt, gatherDecrypt: gatherDecrypt };
}
```

### 3. `index.html` 脚本清单

在 `js/core/hilbert.js` 之前插两行，单文件构建会自动内联（`build-single.mjs` 按 `<script src>` 逐条替换）：

```html
<script src="js/core/hilbert-wasm-bytes.js"></script>
<script src="js/core/hilbert-wasm.js"></script>
<script src="js/core/hilbert.js"></script>
```

### 4. 为什么不用 `fetch('assets/...wasm')`

单文件里 `fetch` 相对路径在 `file://` 下直接失败；`instantiateStreaming` 还要求正确的 `application/wasm` MIME。base64 常量在两种形态下行为一致，少一条分支。

---

## 八、若坚持要做：验收清单

1. **曲线一致性**（最重要）。`scripts/verify-curve.mjs`：Node 里实例化 wasm，对 `1x1`、`3x2`、`17x5`、`64x64`、`1920x1080`、`3840x2160` 逐元素对比 `hilbert2D`，必须完全相等。
2. **往返一致性**：混淆→还原后像素逐字节相同；带 alpha 的 PNG 透明通道不丢。
3. **历史兼容**：旧版（纯 JS）混淆出的图，新版能还原。
4. **回退路径**：把 `HILBERT_WASM_BASE64` 置空，功能正常，日志有回退提示。
5. **单文件**：`pnpm build` 后 `file://` 直开 `dist/single/index.html` 正常。
6. **性能**：浏览器里用打点记录首次/命中耗时。按本机数据预期：4K 首次约 210 ms → 约 214 ms（即无改善），**如果跑出这个结果，就应当放弃合并**。

---

## 九、真要提速，该往哪看

按本机数据排序，性价比从高到低：

1. **PNG 编码**：每张图都要做，通常 100–500 ms，是最可能的大头。可试 `OffscreenCanvas.convertToBlob({type:'image/webp', quality})` 或降低中间编码质量。
2. **缩略图路径**：已经复用 canvas，但可以进一步降采样尺寸。
3. **存储适配层**：IndexedDB 写入大 Blob 的耗时容易被忽略，值得打点。
4. **并发度**：`pool.size * 2` 是否合适，取决于主线程编码能力；实测调参可能比 WASM 收益大。
5. **曲线生成**：只在首次、每尺寸一次，且只占每次批量处理的 1% 以下——优先级最低。

---

## 十、参考

- [core::arch::wasm32](https://doc.rust-lang.org/core/arch/wasm32/index.html)（模块 1.33 稳定）
- [WebAssembly roadmap](https://webassembly.org/roadmap/)（SIMD：Chrome 91+ / Firefox 89+ / Safari 16.4+）
- [Rust 2024 unsafe attributes](https://doc.rust-lang.org/edition-guide/rust-2024/unsafe-attributes.html)
