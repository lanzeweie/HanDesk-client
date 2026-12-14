//! 局域网设备发现：扫描 `_handeckd._tcp.local.`。
//!
//! 用 `mdns-sd`（纯 Rust，无系统 Bonjour/Avahi 依赖），这样 Android 交叉编译
//! 不需要额外原生库 —— 这是它相对 `zeroconf` crate 的关键优势。

use std::collections::HashSet;
use std::time::{Duration, Instant};

use serde::Serialize;

const SERVICE_TYPE: &str = "_handeckd._tcp.local.";
const SCAN_TIMEOUT: Duration = Duration::from_secs(5);
const POLL_SLICE: Duration = Duration::from_millis(300);

#[derive(Debug, Clone, Serialize)]
pub struct MdnsHost {
    /// 电脑的稳定标识（TXT `id`）：换 IP、换实例名都不变，手机靠它认回同一台。
    pub id: Option<String>,
    pub name: String,
    pub ip: String,
    pub port: u16,
}

#[tauri::command]
pub async fn scan_mdns() -> Result<Vec<MdnsHost>, String> {
    tauri::async_runtime::spawn_blocking(scan_blocking)
        .await
        .map_err(|err| format!("扫描任务失败: {err}"))?
}

fn scan_blocking() -> Result<Vec<MdnsHost>, String> {
    use mdns_sd::{ServiceDaemon, ServiceEvent};

    let daemon = ServiceDaemon::new().map_err(|err| format!("mDNS 初始化失败: {err}"))?;
    let receiver = daemon
        .browse(SERVICE_TYPE)
        .map_err(|err| format!("mDNS 浏览失败: {err}"))?;

    let deadline = Instant::now() + SCAN_TIMEOUT;
    let mut seen: HashSet<String> = HashSet::new();
    let mut hosts: Vec<MdnsHost> = Vec::new();

    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            break;
        }
        match receiver.recv_timeout(remaining.min(POLL_SLICE)) {
            Ok(ServiceEvent::ServiceResolved(resolved)) => {
                let ip = resolved
                    .get_addresses_v4()
                    .iter()
                    .next()
                    .map(|addr| addr.to_string());
                let Some(ip) = ip else { continue };
                if !seen.insert(resolved.fullname.clone()) {
                    continue;
                }
                hosts.push(MdnsHost {
                    // 实例名里带着每次启动都会变的随机短码，标识只能从 TXT 拿。
                    // 空值和非 UTF-8 都会退化成 Some("")/None，统一按「没有」处理。
                    id: resolved
                        .get_property_val_str("id")
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string),
                    // TXT 的 name 才是用户起的设备名；实例名只是 ASCII 兜底。
                    name: resolved
                        .get_property_val_str("name")
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string)
                        .unwrap_or_else(|| {
                            mdns_sd::instance_name_unescaped(&resolved.fullname).to_string()
                        }),
                    ip,
                    port: resolved.get_port(),
                });
            }
            Ok(_) => {}
            Err(_) => {
                // 超时或通道关闭；超时继续等下一片，关闭则退出
                if receiver.is_disconnected() {
                    break;
                }
            }
        }
    }

    let _ = daemon.stop_browse(SERVICE_TYPE);
    let _ = daemon.shutdown();
    Ok(hosts)
}
