//! HanDeck 扫码插件：真机配对时调起后置摄像头读二维码。
//!
//! 为什么不做成网页里的 `<video>` + `BarcodeDetector`：Android WebView 里
//! `getUserMedia` 要求宿主接管 `onPermissionRequest`，Tauri 默认不放行，
//! 而且相机权限、对焦、旋转这些在 WebView 里全是坑。走原生 CameraX 只多一层
//! Kotlin，换来的是拿得到、扫得动。
//!
//! 浏览器预览里没有这个插件，前端按 `window.__TAURI__` 是否存在决定显示不显示扫码入口。
//!
//! 命令名：前端 `plugin:handeck-scanner|scan_qr` → Rust `scan_qr`
//! → Kotlin `scanQr`（Kotlin 侧命名风格不同，走的是 `run_mobile_plugin` 的字符串）。

use serde::{Deserialize, Serialize};
use tauri::Manager;

#[cfg(target_os = "android")]
mod android;
#[cfg(not(target_os = "android"))]
mod unsupported;

#[cfg(target_os = "android")]
pub use android::Scanner;
#[cfg(not(target_os = "android"))]
pub use unsupported::Scanner;

/// 扫码结果。
///
/// - 扫到内容：`{ "text": "handeckd://pair?..." }`
/// - 相机或权限出问题：`{ "error": "camera_permission_denied" }`，错误码交给前端翻成中文
/// - 用户按返回键：整个返回 `null`
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ScanOutcome {
    #[serde(default)]
    pub text: Option<String>,
    #[serde(default)]
    pub error: Option<String>,
}

#[tauri::command]
async fn scan_qr<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
) -> Result<Option<ScanOutcome>, String> {
    app.state::<Scanner<R>>().scan_qr()
}

/// 初始化插件。
pub fn init<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::new("handeck-scanner")
        .invoke_handler(tauri::generate_handler![scan_qr])
        .setup(|app, api| {
            #[cfg(target_os = "android")]
            let scanner = android::init(app, api)?;
            #[cfg(not(target_os = "android"))]
            let scanner = unsupported::init(app, api)?;
            app.manage(scanner);
            Ok(())
        })
        .build()
}
