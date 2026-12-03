//! 桌面与 iOS 的空实现。
//!
//! 桌面版客户端本来就用浏览器外壳预览，配对靠粘贴；iOS 侧还没写 Swift 插件。
//! 两边都保留同名类型，`lib.rs` 只写一份命令，避免到处 `#[cfg]`。

use serde::de::DeserializeOwned;
use tauri::{plugin::PluginApi, AppHandle, Runtime};

use crate::ScanOutcome;

pub fn init<R: Runtime, C: DeserializeOwned>(
    _app: &AppHandle<R>,
    _api: PluginApi<R, C>,
) -> Result<Scanner<R>, String> {
    Ok(Scanner(std::marker::PhantomData))
}

pub struct Scanner<R: Runtime>(std::marker::PhantomData<fn() -> R>);

impl<R: Runtime> Scanner<R> {
    pub fn scan_qr(&self) -> Result<Option<ScanOutcome>, String> {
        Err("扫码只支持 Android 手机".into())
    }
}
