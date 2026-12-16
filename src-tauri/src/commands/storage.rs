//! 本地配对数据读写。
//!
//! tauri-plugin-store 直接截断覆盖原文件，且读取/反序列化失败被吞成空表；
//! 手机在写盘窗口被系统杀掉后，残缺的 handeck.json 会被当成「从没配对过」。
//! 这里改成原子替换并保留上一份完整备份，读取失败时明确报错，绝不当成空数据。

use serde_json::Value;
use std::fs::{self, OpenOptions};
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::path::BaseDirectory;
use tauri::{AppHandle, Manager};

const STORE_FILE: &str = "handeck.json";
const BACKUP_FILE: &str = "handeck.json.bak";
const TEMP_FILE: &str = "handeck.json.tmp";
const BACKUP_TEMP_FILE: &str = "handeck.json.bak.tmp";
const CORRUPT_FILE: &str = "handeck.json.corrupt";
const HOSTS_KEY: &str = "hosts";

// 读写共用一把进程内锁：哪怕有并发 IPC，也不会交错写同一份快照或临时文件。
static STORAGE_LOCK: Mutex<()> = Mutex::new(());

struct LoadedStore {
    value: Value,
    bytes: Vec<u8>,
}

enum LoadProblem {
    Corrupt(String),
    Io(String),
}

fn store_path(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .resolve(STORE_FILE, BaseDirectory::AppData)
        .map_err(|err| format!("无法定位应用数据目录：{err}"))
}

fn sibling(primary: &Path, name: &str) -> PathBuf {
    primary.with_file_name(name)
}

/// 顶层必须是对象；带 hosts 时必须是数组（空数组是用户主动删光的合法状态）。
fn is_valid_store(value: &Value) -> bool {
    match value.as_object() {
        Some(map) => map.get(HOSTS_KEY).map_or(true, |hosts| hosts.is_array()),
        None => false,
    }
}

/// 只有真的带了设备列表的数据才值得当备份，避免只写了一个 activeHostId 把好备份顶掉。
fn is_backup_worthy(value: &Value) -> bool {
    match value.as_object() {
        Some(map) => map.get(HOSTS_KEY).map_or(false, |hosts| hosts.is_array()),
        None => false,
    }
}

fn read_store(path: &Path) -> Result<Option<LoadedStore>, LoadProblem> {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(err) if err.kind() == ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(LoadProblem::Io(err.to_string())),
    };
    match serde_json::from_slice::<Value>(&bytes) {
        Ok(value) if is_valid_store(&value) => Ok(Some(LoadedStore { value, bytes })),
        Ok(_) => Err(LoadProblem::Corrupt("内容格式不正确".to_string())),
        Err(err) => Err(LoadProblem::Corrupt(err.to_string())),
    }
}

fn write_synced(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let mut file = OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(true)
        .open(path)
        .map_err(|err| format!("打开 {} 失败：{err}", path.display()))?;
    file.write_all(bytes)
        .map_err(|err| format!("写入 {} 失败：{err}", path.display()))?;
    file.sync_all()
        .map_err(|err| format!("刷新 {} 失败：{err}", path.display()))?;
    Ok(())
}

#[cfg(unix)]
fn sync_parent_dir(path: &Path) {
    if let Some(parent) = path.parent() {
        if let Ok(dir) = std::fs::File::open(parent) {
            let _ = dir.sync_all();
        }
    }
}

#[cfg(not(unix))]
fn sync_parent_dir(_path: &Path) {}

fn replace_file(temp: &Path, target: &Path) -> Result<(), String> {
    fs::rename(temp, target).map_err(|err| format!("保存 {} 失败：{err}", target.display()))?;
    sync_parent_dir(target);
    Ok(())
}

fn write_backup(primary: &Path, backup: &Path, bytes: &[u8]) -> Result<(), String> {
    let temp = sibling(primary, BACKUP_TEMP_FILE);
    write_synced(&temp, bytes)?;
    replace_file(&temp, backup)
}

/// 主文件有效时才把它轮换为备份；残缺的主文件不能毁掉上一份好备份。
fn refresh_backup(primary: &Path, backup: &Path) -> Result<(), String> {
    let previous = match read_store(primary) {
        Ok(Some(loaded)) if is_backup_worthy(&loaded.value) => loaded,
        _ => return Ok(()),
    };
    write_backup(primary, backup, &previous.bytes)
}

fn backup_is_readable(backup: &Path) -> bool {
    matches!(read_store(backup), Ok(Some(loaded)) if is_backup_worthy(&loaded.value))
}

/// 把无法恢复的损坏主文件挪到旁边保留现场，再按首次启动处理，避免用户永远无法重新配对。
fn quarantine(primary: &Path) -> Result<(), String> {
    let target = sibling(primary, CORRUPT_FILE);
    fs::rename(primary, &target)
        .map_err(|err| format!("{} 已损坏且无法保留：{err}", primary.display()))?;
    sync_parent_dir(&target);
    Ok(())
}

fn load_from_disk(primary: &Path) -> Result<Option<Value>, String> {
    let _guard = STORAGE_LOCK.lock().unwrap_or_else(|err| err.into_inner());
    let backup = sibling(primary, BACKUP_FILE);
    let temp = sibling(primary, TEMP_FILE);

    let mut primary_io = None;
    let mut primary_corrupt = None;
    match read_store(primary) {
        Ok(Some(loaded)) => {
            // 老用户升级后第一次打开就补上备份，不必等到下一次保存。
            if is_backup_worthy(&loaded.value) && !backup_is_readable(&backup) {
                let _ = write_backup(primary, &backup, &loaded.bytes);
            }
            return Ok(Some(loaded.value));
        }
        Ok(None) => {}
        Err(LoadProblem::Io(err)) => primary_io = Some(err),
        Err(LoadProblem::Corrupt(err)) => primary_corrupt = Some(err),
    }

    // 主文件不可读时先试上一份备份，再试上次写完但没来得及替换的临时文件。
    if let Ok(Some(loaded)) = read_store(&backup) {
        if is_backup_worthy(&loaded.value) {
            return Ok(Some(loaded.value));
        }
    }
    if let Ok(Some(loaded)) = read_store(&temp) {
        return Ok(Some(loaded.value));
    }

    if let Some(err) = primary_io {
        return Err(format!("读取本地数据失败，原文件已保留：{err}"));
    }
    if let Some(_err) = primary_corrupt {
        // 内容坏了且既无备份也无临时文件：损坏文件挪到 .corrupt 保留现场，
        // 本次按空库继续，用户重新配对时才能正常写入新数据。
        quarantine(primary)?;
        return Ok(None);
    }
    Ok(None)
}

fn save_to_disk(primary: &Path, data: &Value) -> Result<(), String> {
    let _guard = STORAGE_LOCK.lock().unwrap_or_else(|err| err.into_inner());
    if let Some(parent) = primary.parent() {
        fs::create_dir_all(parent).map_err(|err| format!("创建数据目录失败：{err}"))?;
    }

    let backup = sibling(primary, BACKUP_FILE);
    refresh_backup(primary, &backup)?;

    let bytes =
        serde_json::to_vec_pretty(data).map_err(|err| format!("序列化本地数据失败：{err}"))?;
    let temp = sibling(primary, TEMP_FILE);
    write_synced(&temp, &bytes)?;
    replace_file(&temp, primary)?;

    // 第一次保存还没有上一代，立刻补一份同内容备份；失败不推翻已成功
    // 的主文件写入，下一次保存会重新生成。
    if is_backup_worthy(data) && !backup_is_readable(&backup) {
        let _ = write_backup(primary, &backup, &bytes);
    }
    Ok(())
}

/// 读取整份配对数据。主文件优先，不可读时依次回退到备份、上次写完但没来得及替换的临时文件，逐个校验。
/// 全都不可读且主文件是 IO 错误时原样保留并报错；主文件内容损坏且无可用备份或临时文件时挪到 .corrupt 保留现场。
#[tauri::command]
pub async fn storage_load(app: AppHandle) -> Result<Option<Value>, String> {
    let primary = store_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || load_from_disk(&primary))
        .await
        .map_err(|err| format!("读取本地数据失败：{err}"))?
}

/// 整份数据一次写入。先备份上一代主文件，再把新内容落到临时文件并原子替换主文件。
#[tauri::command]
pub async fn storage_save(app: AppHandle, data: Value) -> Result<(), String> {
    if !is_valid_store(&data) {
        return Err("本地数据格式不正确".to_string());
    }
    let primary = store_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || save_to_disk(&primary, &data))
        .await
        .map_err(|err| format!("写入本地数据失败：{err}"))?
}
