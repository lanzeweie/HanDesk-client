//! 移动端原生能力：屏幕常亮。
//!
//! 震动不走这里 —— 直接用官方 `tauri-plugin-haptics`（Android/iOS 都已实现），
//! 前端调用 `window.__TAURI__.haptics.vibrate(ms)`，省掉一层自写 JNI。

#[tauri::command]
pub fn keep_awake(enable: bool) -> Result<(), String> {
    #[cfg(target_os = "android")]
    {
        android_set_keep_screen_on(enable)
    }

    #[cfg(not(target_os = "android"))]
    {
        // 桌面端只需演示，iOS 需要单独的 Swift 插件（见 client/README.md）
        let _ = enable;
        Ok(())
    }
}

#[cfg(target_os = "android")]
fn android_set_keep_screen_on(enable: bool) -> Result<(), String> {
    use jni::objects::{JObject, JValue};
    use jni::JavaVM;

    const FLAG_KEEP_SCREEN_ON: i32 = 128;

    let context = ndk_context::android_context();
    let vm = unsafe { JavaVM::from_raw(context.vm().cast()) }
        .map_err(|err| format!("获取 JavaVM 失败: {err}"))?;
    let mut env = vm
        .attach_current_thread()
        .map_err(|err| format!("附加 JNI 线程失败: {err}"))?;
    let activity = unsafe { JObject::from_raw(context.context().cast()) };

    let window = env
        .call_method(&activity, "getWindow", "()Landroid/view/Window;", &[])
        .and_then(|value| value.l())
        .map_err(|err| format!("获取 Window 失败: {err}"))?;

    let method = if enable { "addFlags" } else { "clearFlags" };
    env.call_method(
        &window,
        method,
        "(I)V",
        &[JValue::Int(FLAG_KEEP_SCREEN_ON)],
    )
    .map_err(|err| format!("设置常亮标志失败: {err}"))?;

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
