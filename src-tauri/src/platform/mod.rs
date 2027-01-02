//! 按目标操作系统划分的实现模块。
//!
//! 当前提供 `windows`（Windows 桌面端）和 `android`（Android 移动端）两套实现。
//! 后续接入其它系统时新增独立的 `platform/<os>` 模块，不要在现有模块里混入其它系统代码。

#[cfg(not(any(target_os = "windows", target_os = "android")))]
compile_error!("当前工程仅支持 Windows 与 Android 目标；请先在 platform/ 下添加对应系统模块。");

#[cfg(target_os = "windows")]
pub(crate) mod windows;

#[cfg(target_os = "android")]
pub(crate) mod android;
