//! Android 侧绑定：把命令转给 Kotlin 的 `ScannerPlugin`。

use serde::de::DeserializeOwned;
use tauri::{
    plugin::{PluginApi, PluginHandle},
    AppHandle, Runtime,
};

use crate::ScanOutcome;

/// Kotlin 侧的包名 + 类名，必须和 `android/src/main/java` 下的实现一致。
const PLUGIN_IDENTIFIER: &str = "com.handeck.scanner";
const PLUGIN_CLASS: &str = "ScannerPlugin";

pub fn init<R: Runtime, C: DeserializeOwned>(
    _app: &AppHandle<R>,
    api: PluginApi<R, C>,
) -> Result<Scanner<R>, String> {
    let handle = api
        .register_android_plugin(PLUGIN_IDENTIFIER, PLUGIN_CLASS)
        .map_err(|err| format!("扫码插件注册失败: {err}"))?;
    Ok(Scanner(handle))
}

pub struct Scanner<R: Runtime>(PluginHandle<R>);

impl<R: Runtime> Scanner<R> {
    pub fn scan_qr(&self) -> Result<Option<ScanOutcome>, String> {
        self.0
            .run_mobile_plugin("scanQr", ())
            .map_err(|err| format!("扫码失败: {err}"))
    }
}
