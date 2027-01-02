//! Tauri 应用入口：只负责按目标操作系统装配平台模块并分派运行。

mod platform;

#[cfg_attr(target_os = "android", tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(target_os = "windows")]
    platform::windows::run();
    #[cfg(target_os = "android")]
    platform::android::run();
}
