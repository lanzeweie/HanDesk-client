//! 移动端原生能力：屏幕常亮。
//!
//! 常亮由 Android 侧的 `MainActivity` 挂 `FLAG_KEEP_SCREEN_ON` 承担 —— 见
//! `打包资源\android-build.ps1` 里带 `handeck-keep-screen-on` 标记的幂等注入，
//! 以及 `gen\android` 里生成的 `MainActivity.kt`。
//!
//! 为什么不在 Rust 里碰 Window：`ndk_context::android_context()` 拿到的是
//! **ApplicationContext**（tao 初始化时用 `getApplicationContext()` 写进去的），
//! 它没有 `getWindow()`。在这里调只会抛 `NoSuchMethodError` 并把进程带走。
//!
//! 窗口不可见时系统本来就不认这个标志，所以进后台不用显式清掉，这条命令保持空实现。
//!
//! 震动不走这里 —— 直接用官方 `tauri-plugin-haptics`（Android/iOS 都已实现），
//! 前端调用 `window.__TAURI__.haptics.vibrate(ms)`，省掉一层自写 JNI。

#[cfg(desktop)]
use tauri::Manager;

#[tauri::command]
pub fn keep_awake(enable: bool) -> Result<(), String> {
    // 桌面端只是演示，iOS 需要单独的 Swift 插件（见 client/README.md）
    let _ = enable;
    Ok(())
}

/// 这台设备自己的名字，配对时随 PAIR_HELLO 上报，电脑端只用来做设备列表的标签。
///
/// 身份永远是 device_id（UUID），名字重复不会顶掉谁，但同名会让列表分不清，
/// 所以前端在拿不到真名时会退回到「平台 · 短码」。
/// 桌面先取主机名；Android 要读 `Build.MODEL`、iOS 要读 `UIDevice.name`，
/// 这两条原生路径还没接，返回空串让前端自己兜底。
#[tauri::command]
pub fn device_name() -> String {
    for key in ["COMPUTERNAME", "HOSTNAME"] {
        if let Ok(value) = std::env::var(key) {
            let text = value.trim();
            if !text.is_empty() {
                return text.to_string();
            }
        }
    }
    String::new()
}

/// 桌面窗口标题跟随界面语言：中文系统显示「涵涵轻控」，其余显示 HanDeck。
/// 移动端没有独立窗口标题，直接成功返回，前端不必区分平台。
#[tauri::command]
pub fn set_window_title(app: tauri::AppHandle, title: String) -> Result<(), String> {
    #[cfg(desktop)]
    {
        if let Some(window) = app.get_webview_window("main") {
            window.set_title(&title).map_err(|err| err.to_string())?;
        }
    }
    #[cfg(not(desktop))]
    {
        let _ = (app, title);
    }
    Ok(())
}
