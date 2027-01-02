//! Windows 主窗口创建与 WebView2 启动参数。

use std::{collections::BTreeMap, fs};

use super::web::WEB_ENTRY_URL;

const WEBVIEW_DATA_DIR_NAME: &str = ".webview2";

pub(super) fn webview_browser_args() -> String {
    let mut args = String::from("--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection");
    if let Ok(extra) = std::env::var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS") {
        let extra = extra.trim();
        if !extra.is_empty() {
            args.push(' ');
            args.push_str(extra);
        }
    }
    args
}

pub(super) fn create_main_window(
    app: &mut tauri::App,
    initial_config: &BTreeMap<String, String>,
    media_base: &str,
) -> Result<(), Box<dyn std::error::Error>> {
    let url =
        if tauri::is_dev() {
            let dev_url =
                app.config().build.dev_url.clone().ok_or_else(|| {
                    std::io::Error::other("development mode requires build.devUrl")
                })?;
            tauri::WebviewUrl::External(dev_url)
        } else {
            tauri::WebviewUrl::CustomProtocol(
                tauri::Url::parse(WEB_ENTRY_URL).map_err(std::io::Error::other)?,
            )
        };

    let executable = std::env::current_exe()?;
    let executable_dir = executable
        .parent()
        .ok_or_else(|| std::io::Error::other("executable directory is unavailable"))?;
    let webview_data_dir = executable_dir.join(WEBVIEW_DATA_DIR_NAME);
    fs::create_dir_all(&webview_data_dir)?;
    let config_script = format!(
        "window.__APP_PLATFORM__ = 'windows';\nwindow.__WINDOWS_MEDIA_BASE__ = {};\nwindow.__WINDOWS_INITIAL_CONFIG__ = {};\n{}",
        serde_json::to_string(media_base)?,
        serde_json::to_string(initial_config)?,
        include_str!("config_shim.js")
    );
    let initial_theme = match initial_config.get("ui-theme").map(String::as_str) {
        Some("dark") => Some(tauri::Theme::Dark),
        Some("light") => Some(tauri::Theme::Light),
        _ => None,
    };

    let mut builder = tauri::WebviewWindowBuilder::new(&*app, "main", url)
        .title("图片混淆工具")
        .inner_size(1360.0, 860.0)
        .min_inner_size(1024.0, 620.0)
        .center()
        .resizable(true)
        .fullscreen(false)
        .theme(initial_theme)
        .data_directory(webview_data_dir)
        .initialization_script(config_script);
    let browser_args = webview_browser_args();
    builder = builder
        .additional_browser_args(&browser_args)
        .drag_and_drop(true);
    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon)?;
    }
    builder.build()?;
    Ok(())
}
