# HanDeck 客户端（Tauri v2）

前端是**纯静态 HTML/CSS/JS**：没有打包器，但 Tailwind、Lucide 图标与 Inter 字体都已经
落成本地文件，**断网、只连局域网也能完整显示**。因此 `tauri.conf.json` 里必须开启
`withGlobalTauri: true`，插件与核心 API 只能通过 `window.__TAURI__` 访问。

## 目录

```
src/
  index.html            主界面（DOM 骨架）
  css/tailwind.css      Tailwind 产物（由 tailwind.config.js 生成，入库）
  css/fonts.css         Inter 的 @font-face（latin 子集）
  css/styles.css        自定义样式（触控板玻璃质感、滑块、气泡动画、教程覆盖层）
  fonts/inter-*.woff2   Inter 400/500/600/700 的 latin 子集
  vendor/lucide-lite.js 图标子集（只含用到的图标，ISC 许可）
  js/state.js           全局状态（唯一数据源，setter 修改）
  js/store.js           Tauri Store 持久化，浏览器调试降级 localStorage
  js/auth.js            HMAC-SHA256 / PBKDF2 / PIN 配对 / 二维码链接配对
  js/protocol.js        发包签名、收帧分发、回执等待
  js/ws-pool.js         连接池、鉴权握手、心跳、指数退避重连
  js/ui-hosts.js        顶部多主机胶囊
  js/ui-sliders.js      音量 / 亮度胶囊滑块
  js/ui-trackpad.js     玻璃触控板手势引擎 + 底栏三键
  js/ui-dpad.js         D-Pad 11 键
  js/ui-media.js        媒体控制 + 剪贴板快传
  js/ui-bento.js        自定指令卡片渲染 + 二次确认抽屉
  js/ui-toast.js        顶部气泡
  js/app.js             入口：装配、配对弹窗、报文抽屉、Tab 切换
src-tauri/
  src/lib.rs            Tauri 入口，注册 store / haptics 插件与命令
  src/commands/mdns.rs  scan_mdns()：mdns-sd 扫描 _handeckd._tcp.local.
  src/commands/native.rs keep_awake()：Android FLAG_KEEP_SCREEN_ON
  capabilities/default.json  权限声明（store + haptics）
  Info.plist            iOS ATS 与本地网络声明
  tauri.conf.json       identifier / frontendDist / withGlobalTauri
```

## 开发与构建

```powershell
# 桌面预览（前端与手机端完全同一套代码，最方便的 UI 调试方式）
cargo tauri dev

# Android
cargo tauri android init
cargo tauri android dev
cargo tauri android build --apk
```

前置：Rust ≥ 1.90、`rustup target add aarch64-linux-android armv7-linux-androideabi i686-linux-android x86_64-linux-android`、
Android SDK + NDK、`JAVA_HOME` 指向 **JDK 17–21**（AGP 8.11 不接受更新的 JDK）、`build-tools` 已安装。
桌面构建还需要 MSVC C++ Build Tools 与 WebView2 Runtime。

**不需要 Android Studio**：它只是 IDE，`tauri android build` 走的是 `gen/android/gradlew`。

## 手机浏览器直接预览（无 Android 工具链）

```powershell
.\.venv\Scripts\python.exe -m http.server 8123 --bind 0.0.0.0 --directory client\src
```

手机打开 `http://<电脑局域网IP>:8123/`，配对时填同一 IP + 服务端端口。
这条路径能验证完整 UI、真实 WebSocket、配对、滑块、媒体、剪贴板、Bento、D-Pad 与真实触控手势。

**扫码配对**：手机浏览器拿不到摄像头（`getUserMedia` 与 `BarcodeDetector` 都要求安全上下文，
`http://192.168.x.x` 不是），所以流程是「手机系统相机扫码 → 复制文字 → 粘贴到配对弹窗的
『扫码配对』输入框 → 解析并配对」。链接里已经带 ip / port / session_key / name，粘贴一次全部填好。
原生壳（装到手机上的 APK）不受这条限制：配对弹窗里的「扫码配对」按钮直接调起后置摄像头。

**加密降级**：`http://192.168.x.x` 不是安全上下文，浏览器会禁用 `crypto.subtle`。
`auth.js` 因此内置一套纯 JS 的 SHA-256 / HMAC / PBKDF2 兜底，两条路径输出逐字节一致
（100k 次 PBKDF2 在桌面约 0.8 秒，手机约 1–3 秒）。有 Web Crypto 时优先用它。

限制：
- 手机浏览器下 `navigator.clipboard.readText()` 不可用，剪贴板「粘贴」按钮会提示失败，长按输入框手动粘贴即可。
- 「扫描局域网」需要 Rust 侧 mDNS，浏览器没有这个能力，入口会自动隐藏。

## 样式与图标（全部本地）

界面不请求任何外部资源，手机只连着没有外网的局域网也能正常显示。

- **Tailwind**：`src/css/tailwind.css` 是生成物，入库。改了类名或 token 之后重新生成：

  ```powershell
  npx --yes tailwindcss@3.4.17 -c tailwind.config.js -i tailwind.input.css -o src/css/tailwind.css --minify
  ```

  配置在 `tailwind.config.js`，扫描 `src/**/*.{html,js}`。注意：类名必须是完整字面量，
  用 `` `bg-${color}` `` 这种拼出来的类 Tailwind 扫不到。
- **图标**：`src/vendor/lucide-lite.js` 是 lucide 的子集，名单取自
  `server/editor/static/icons.js` 的图标库 + 页面里写死的 `data-lucide`。编辑器新增图标时，
  从 lucide 取对应 SVG 节点补进文件里的 `ICONS` 表，否则手机上会退化成圆圈。
- **字体**：Inter 的 latin 子集放在 `src/fonts/`，中文继续走系统字体。

## 明文 `ws://` 的配置

桌面端没有限制。移动端要分开看：

**Android（debug 包）**：Tauri 模板的 `manifestPlaceholders["usesCleartextTraffic"]` 在 debug 构建里是
`true`，开箱即用。

**Android（release 包）**：模板默认 `false`，Android 9+ 会拦掉明文连接。二选一：

1. 编辑 `src-tauri/gen/android/app/build.gradle.kts`，在 `release` 块里加
   ```kotlin
   manifestPlaceholders["usesCleartextTraffic"] = "true"
   ```
2. 或建立 `src-tauri/gen/android/app/src/main/res/xml/network_security_config.xml`：
   ```xml
   <?xml version="1.0" encoding="utf-8"?>
   <network-security-config>
       <!-- 局域网控制器必须允许明文，DOMAIN 形式无法表达网段，只能整体放开 -->
       <base-config cleartextTrafficPermitted="true" />
   </network-security-config>
   ```
   然后在 `AndroidManifest.xml` 的 `<application>` 上加
   `android:networkSecurityConfig="@xml/network_security_config"`。

**Android 17（API 37）起连局域网需要 `ACCESS_LOCAL_NETWORK`**：Tauri 只在 debug 库 manifest 里声明它，
release 包要在 `gen/android/app/src/main/AndroidManifest.xml` 里自己补：

```xml
<uses-permission android:name="android.permission.ACCESS_LOCAL_NETWORK" />
```

**iOS**：ATS 与本地网络声明已写在 `src-tauri/Info.plist`，Tauri 构建时会合并进 Xcode 工程
（不要直接改 `gen/apple/**/Info.plist`，下次构建会被覆盖）。

> `gen/` 目录由 `tauri android init` / `ios init` 生成，不入库。上面的 gradle/manifest 改动需要在
> 每个新生成的工程里重做一遍，建议写进团队 checklist。

## 原生能力

| 能力 | 实现 |
|---|---|
| 震动 | 官方 `tauri-plugin-haptics`，前端 `window.__TAURI__.haptics.vibrate(ms)`，Rust 侧不重复实现 |
| 屏幕常亮 | Android 由生成的 `MainActivity` 挂 `FLAG_KEEP_SCREEN_ON`（`打包资源\android-build.ps1` 幂等注入）；`keep_awake(enable)` 保留成前端可调的空实现 —— `ndk_context` 拿到的是 ApplicationContext，没有 `getWindow()`；**iOS 尚未接入** |
| mDNS 扫描 | `mdns-sd 0.22`（纯 Rust，无 Bonjour/Avahi 依赖，Android 交叉编译友好） |
| 安全存储 | 官方 `tauri-plugin-store`，会话密钥按 `sessionKey:<device_id>` 单独存 |
| 扫码 | 自写插件 `src-tauri/plugins/handeck-scanner`：Android 用 CameraX 取 YUV 帧 + ZXing core 解码（纯 Java，不吃 Google Play 服务），前端命令 `plugin:handeck-scanner|scan_qr`；iOS 未实现 |

## 二维码深链（未接入）

服务端会生成 `handeckd://pair?ip=…&port=…&key=…&name=…`。当前客户端支持两种落地方式：

- 配对弹窗「粘贴二维码链接」：从剪贴板读取该 URL 直接完成配对。
- 配对弹窗「扫码配对」：Android 原生壳里调后置摄像头扫，扫到即配对。
- 还没做的是「点链接直接拉起 App」—— 那需要 `tauri-plugin-deep-link` 注册 `handeckd` scheme。

## 已覆盖的行为

- 多主机同时保持连接，顶部胶囊切换；单主机断线只影响该主机。
- 心跳 15s / 回执 5s / 连续 2 次丢失断开；重连退避 `min(15s, 1s×1.5ⁿ) × (0.8~1.2)`；切回前台立即重探。
- `HID_MOUSE_MOVE` / `HID_MOUSE_SCROLL` 不计签名（协议豁免），其余帧全部签名。
- 撤销授权（`DEVICE_REVOKED` / `DEVICE_NOT_PAIRED`）会停在「待重配」态，不再无意义重连。
