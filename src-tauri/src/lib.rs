//! HanDeck 客户端：Tauri v2 入口。
//!
//! 前端是纯静态 HTML/CSS/JS（无 npm 构建），所以 `withGlobalTauri` 必须开启：
//! 插件与核心 API 只能通过 `window.__TAURI__` 访问。

mod commands;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_store::Builder::default().build())
        .plugin(tauri_plugin_haptics::init())
        .invoke_handler(tauri::generate_handler![
            commands::mdns::scan_mdns,
            commands::native::keep_awake,
            commands::native::device_name
        ])
        .run(tauri::generate_context!())
        .expect("启动 HanDeck 客户端失败");
}
