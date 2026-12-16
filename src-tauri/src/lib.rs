//! HanDeck 客户端：Tauri v2 入口。
//!
//! 前端是纯静态 HTML/CSS/JS（无 npm 构建），所以 `withGlobalTauri` 必须开启：
//! 插件与核心 API 只能通过 `window.__TAURI__` 访问。
//!
//! opener 插件只为一件事而装：版本更新弹窗里的「前往下载」要在手机上用系统
//! 浏览器打开 GitHub 页面。WebView 里的 `window.open` 在移动端打不开外链。

mod commands;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_haptics::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_handeck_scanner::init())
        .invoke_handler(tauri::generate_handler![
            commands::mdns::scan_mdns,
            commands::native::keep_awake,
            commands::native::device_name,
            commands::native::set_window_title,
            commands::storage::storage_load,
            commands::storage::storage_save
        ])
        .run(tauri::generate_context!())
        .expect("启动 HanDeck 客户端失败");
}
