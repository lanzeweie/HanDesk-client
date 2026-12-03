const COMMANDS: &[&str] = &["scan_qr"];

fn main() {
    tauri_plugin::Builder::new(COMMANDS)
        .android_path("android")
        .try_build()
        .expect("扫码插件构建配置有误");
}
