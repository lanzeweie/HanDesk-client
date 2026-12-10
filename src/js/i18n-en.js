/* 英文文案表：key 是中文原文（见 js/i18n.js 的约定）。
   只放界面上看得见的文字：按钮、标题、提示、错误。注释和 console 日志不进这里。
   漏掉的条目在英文界面里显示中文，一眼能看出还没翻，不会变成空白。

   约定：key 一律用单引号包起来。中文原文里常见全角逗号、顿号、括号，
   不加引号会直接变成语法错误（踩过）。
   带变量的条目用 {name} 占位，调用侧写 t('原文', { name })。 */
(function (global) {
    'use strict';

    const HD = (global.HanDeck = global.HanDeck || {});

    HD.i18nEn = {
        // ------------------------------------------------------------------ //
        // 品牌与窗口
        // ------------------------------------------------------------------ //
        '{name} · 桌面智能遥控器': '{name} · Desktop Remote',
        'HanDeck · 桌面智能遥控器': 'HanDeck · Desktop Remote',
        'HanDeck 电脑': 'HanDeck computer',

        // ------------------------------------------------------------------ //
        // 顶栏 / 标签页 / 离线条
        // ------------------------------------------------------------------ //
        '关于与外观': 'About & Appearance',
        '查看加密通信报文日志': 'Encrypted traffic log',
        '添加设备': 'Add computer',
        '内置命令': 'Built-in',
        '自定指令': 'Custom',
        '当前设备未连接': 'Not connected',
        '点右侧重新连接': 'Tap Reconnect',
        '立即连接': 'Reconnect',
        '连不上「{name}」，确认电脑端在运行':
            'Can’t reach “{name}” — make sure it’s running',
        '提供给开发者进行日志排查，非必要不需要打开':
            'Developer log for troubleshooting — only turn it on when needed',
        '显示实时加密通信报文日志': 'Show live encrypted traffic log',

        // ------------------------------------------------------------------ //
        // 音量 / 亮度
        // ------------------------------------------------------------------ //
        '音量': 'Volume',
        '亮度': 'Brightness',
        '切换静音': 'Toggle mute',
        '已静音': 'Muted',
        '不支持': 'N/A',
        '已开启静音': 'Muted',
        '音量已恢复至 {value}%': 'Volume back to {value}%',

        // ------------------------------------------------------------------ //
        // 触摸板
        // ------------------------------------------------------------------ //
        '触摸板': 'Trackpad',
        '快捷键': 'Shortcuts',
        '禁用': 'Disable',
        '启用': 'Enable',
        '禁用触摸板手势': 'Disable gestures',
        '启用触摸板手势': 'Enable gestures',
        '放大操作区': 'Expand',
        '收起操作区': 'Collapse',
        '横屏使用': 'Landscape',
        '恢复竖屏': 'Portrait',
        '单指移动 · 轻点左键 · 双指滚动 · 双指轻点右键':
            'One finger to move · Tap to click · Two fingers to scroll · Two-finger tap for right click',
        '长按拖拽框选 · 双击后滑动锁定拖拽': 'Long-press to drag · Double-tap then slide to lock drag',
        '拖拽中 · 移动手指框选': 'Dragging · move to select',
        '拖拽锁定 · 再轻点一次放下': 'Drag locked · tap once to drop',
        '触摸板已禁用': 'Trackpad disabled',
        '触摸板已恢复': 'Trackpad back on',
        '手势已停用，页面恢复原生滚动': 'Gestures off — the page scrolls normally',
        '下滑查看更多快捷键': 'Scroll for more shortcuts',
        '拖拽中': 'Dragging',
        '就绪': 'Ready',
        '已禁用': 'Disabled',
        '多指': 'Multi-touch',
        '滚动': 'Scroll',
        '滚动 {delta}': 'Scroll {delta}',

        // ------------------------------------------------------------------ //
        // 方向键气泡
        // ------------------------------------------------------------------ //
        '看片与全屏': 'Video & fullscreen',
        '播放暂停': 'Play/Pause',
        '网页全屏': 'Web fullscreen',
        '退出': 'Exit',
        '静音': 'Mute',
        '窗口全屏': 'Window fullscreen',
        '浏览器全屏': 'Browser fullscreen',
        '网页与翻页': 'Web & paging',
        '上一页': 'Page up',
        '下一页': 'Page down',
        '刷新': 'Refresh',
        '上一标签': 'Prev tab',
        '下一标签': 'Next tab',
        '后退': 'Back',
        '窗口': 'Window',
        '切回上窗': 'Last window',
        '所有窗口': 'All windows',
        '最大化': 'Maximize',
        '显示桌面': 'Show desktop',
        '关标签': 'Close tab',
        '关程序': 'Close app',
        '救场与微调': 'Recovery & tweaks',
        '恢复标签': 'Reopen tab',
        '放大': 'Zoom in',
        '缩小': 'Zoom out',
        '切焦点': 'Next field',
        '撤销': 'Undo',
        '保存': 'Save',

        // ------------------------------------------------------------------ //
        // 媒体与剪贴板
        // ------------------------------------------------------------------ //
        '等待媒体会话': 'Waiting for media',
        '未检测到正在播放的内容': 'Nothing playing right now',
        '未在播放': 'Not playing',
        '正在播放': 'Playing',
        '已暂停': 'Paused',
        '发送文字或链接到电脑剪贴板...': 'Send text or a link to the computer clipboard…',
        '读取手机剪贴板': 'Read phone clipboard',
        '请输入要发送的文字或链接': 'Type something to send first',
        '写入剪贴板失败': 'Could not write to the clipboard',
        '已发送 {count} 个字符到电脑剪贴板': 'Sent {count} characters to the computer clipboard',
        '发送超时，请检查连接': 'Send timed out — check the connection',
        '已填入手机剪贴板内容': 'Filled from the phone clipboard',
        '手机剪贴板为空': 'The phone clipboard is empty',
        '无法读取手机剪贴板，请手动粘贴': 'Could not read the phone clipboard — paste manually',

        // ------------------------------------------------------------------ //
        // 自定指令卡片
        // ------------------------------------------------------------------ //
        '这台电脑还没有配置自定指令': 'No custom commands on this computer yet',
        '在电脑托盘打开编辑器 → 自定指令 → 保存': 'Open the editor from the computer tray → Custom commands → Save',
        '运行中': 'Running',
        '需确认': 'Confirm',
        '已开启': 'On',
        '已关闭': 'Off',
        '上一次还在跑，等它结束再调': 'The last run is still going — wait for it to finish',
        '没有收到这台电脑的回应，检查连接': 'No response from this computer — check the connection',
        '执行超时，请检查连接': 'Timed out — check the connection',
        '已执行：{name}': 'Done: {name}',
        '{name} 已开启': '{name} is on',
        '{name} 已关闭': '{name} is off',
        '{name} 已设为 {value}': '{name} set to {value}',
        '确认执行「{name}」？': 'Run “{name}”?',
        '此操作将直接影响远程电脑状态。': 'This changes the state of the remote computer.',
        '已发送指令：{name}': 'Sent: {name}',

        // ------------------------------------------------------------------ //
        // 执行输出抽屉
        // ------------------------------------------------------------------ //
        '执行输出': 'Output',
        '执行回执': 'Result',
        '已完成': 'Finished',
        '已强制结束': 'Stopped',
        '执行失败': 'Failed',
        '强制结束': 'Stop',
        '确认结束': 'Stop it',
        '正在结束…': 'Stopping…',
        '电脑没有回应，确认它还在线': 'No response — is the computer still on?',
        '没发出去，检查连接': 'Not sent — check the connection',
        '开始于 {time}': 'Started {time}',
        '结束于 {time}': 'Ended {time}',
        '用时 {time}': 'Took {time}',
        '退出码 {code}': 'Exit code {code}',
        '已启动「{name}」': 'Started “{name}”',
        '长时间没有输出，已停掉': 'No output for a while — stopped',
        '跑满时长上限，已停掉': 'Hit the time limit — stopped',
        '指令': 'Command',
        '「{name}」执行完成': '“{name}” finished',
        '「{name}」已强制结束': '“{name}” stopped',
        '「{name}」执行失败': '“{name}” failed',
        '「{name}」{reason}': '“{name}” — {reason}',
        '成功': 'OK',
        '失败': 'Failed',
        '超时': 'Timeout',
        '已结束': 'Ended',

        // ------------------------------------------------------------------ //
        // 设备胶囊 / 移除设备
        // ------------------------------------------------------------------ //
        '待重配': 'Repair',
        '离线': 'offline',
        '在线': 'online',
        '已切换至「{name}」': 'Switched to “{name}”',
        '移除「{name}」？': 'Remove “{name}”?',
        '这台手机会删掉它的配对密钥并断开连接，下次要用得重新扫码。':
            'This phone forgets the pairing key and disconnects. You will need to scan again next time.',
        '移除': 'Remove',
        '已移除「{name}」': 'Removed “{name}”',
        '已连接「{name}」': 'Connected to “{name}”',
        '这台电脑已解除授权，请重新配对': 'This computer revoked access — pair it again',
        '鉴权失败，会话密钥不一致，请重新配对': 'Auth failed — key mismatch, pair it again',
        '电脑端已下线': 'The computer went offline',
        '这台电脑需要重新配对': 'This computer needs repairing',

        // ------------------------------------------------------------------ //
        // 配对
        // ------------------------------------------------------------------ //
        '添加电脑': 'Add a computer',
        '电脑右下角托盘点「配对新手机」，把二维码扫出来的整段文字粘到下面。':
            'Right-click the tray icon on the computer, choose “Pair new phone”, then paste the scanned text below.',
        '扫码配对': 'Scan QR code',
        '粘贴扫码结果': 'Paste scan result',
        '读剪贴板': 'From clipboard',
        '连接': 'Connect',
        '改用 6 位口令': 'Use a 6-digit PIN',
        '电脑 IP': 'Computer IP',
        '6 位口令': '6-digit PIN',
        '扫描局域网': 'Scan network',
        '用口令连接': 'Connect with PIN',
        '先把扫码结果粘贴进来': 'Paste the scan result first',
        '这看起来不是 HanDeck 的配对内容': 'That does not look like a HanDeck pairing code',
        '正在连接…': 'Connecting…',
        '正在尝试重新连接…': 'Reconnecting…',
        '已添加「{name}」': 'Added “{name}”',
        '已保存「{name}」，但连接失败，点顶栏「立即连接」重试':
            'Saved “{name}” but could not connect — tap Reconnect at the top',
        '连接失败，请重试': 'Connection failed — try again',
        '剪贴板是空的': 'The clipboard is empty',
        '浏览器不让读剪贴板，长按输入框手动粘贴':
            'The browser blocked clipboard access — long-press the field to paste',
        '把电脑上的二维码放进取景框': 'Point the camera at the QR code on the computer',
        '已取消扫码': 'Scan cancelled',
        '扫码没打开，再试一次': 'The scanner did not open — try again',
        '没扫到内容，再扫一次': 'Nothing scanned — try again',
        '没拿到相机权限，去系统设置里给这个应用打开相机':
            'No camera permission — allow the camera for this app in system settings',
        '相机没启动起来，退出重进再试': 'The camera did not start — reopen the app',
        '先填电脑的 IP 地址': 'Enter the computer IP first',
        '口令是 6 位数字': 'The PIN is 6 digits',
        '正在核对口令…': 'Checking the PIN…',
        '扫描中…': 'Scanning…',
        '正在扫描同一局域网的电脑…': 'Scanning your network…',
        '没扫到，手动填 IP': 'Nothing found — enter the IP manually',
        '找到 {count} 台，选一台再填口令': 'Found {count} — pick one and enter the PIN',
        '找到 {count} 台：{names}': 'Found {count}: {names}',
        '扫描失败，手动填 IP': 'Scan failed — enter the IP manually',
        '电脑右下角托盘点「配对新手机」，点下面的「扫码配对」扫弹出的二维码。':
            'Right-click the tray icon on the computer, choose “Pair new phone”, then tap “Scan QR code” below.',
        '、': ', ',

        // ------------------------------------------------------------------ //
        // 配对握手错误
        // ------------------------------------------------------------------ //
        '哈希模块没加载，配对的前端文件不完整': 'Hash module missing — the frontend files are incomplete',
        '十六进制字符串长度为奇数': 'Odd-length hex string',
        'PBKDF2 计算超时': 'PBKDF2 timed out',
        'PBKDF2 线程异常': 'PBKDF2 worker failed',
        '这段内容不是配对信息': 'This is not pairing data',
        '配对信息不完整，重新扫一次': 'Pairing data incomplete — scan again',
        '电脑没有回应，稍后重试': 'No response from the computer — try again',
        '连不上这台电脑，确认它开着、和手机连着同一个 Wi-Fi':
            'Cannot reach this computer — make sure it is on and on the same Wi-Fi',
        '连接超时，稍后重试': 'Connection timed out — try again',
        '这台电脑的版本不支持口令配对，请改用扫码':
            'This computer is too old for PIN pairing — scan the QR code instead',
        '口令不对，或者已经过期': 'Wrong or expired PIN',
        '配对已失效，请在电脑上重新点「配对新手机」':
            'Pairing expired — start “Pair new phone” on the computer again',
        '这台电脑已经添加过了': 'This computer is already added',
        '配对信息对不上，重新扫一次码': 'Pairing data mismatch — scan again',
        '配对失败，请在电脑上重新点「配对新设备」': 'Pairing failed — start pairing on the computer again',

        // ------------------------------------------------------------------ //
        // 协议层错误
        // ------------------------------------------------------------------ //
        '等待回执超时': 'Timed out waiting for a reply',
        '拒绝执行：这台电脑没有配置该动作': 'Refused — this action is not configured on that computer',
        '该动作需要二次确认': 'This action needs confirmation',
        '执行失败：{reason}': 'Failed: {reason}',
        '未知原因': 'unknown reason',
        '设备未连接': 'Device not connected',
        '缺少会话密钥，请重新配对': 'Missing session key — pair again',
        '还没有选择设备': 'No computer selected',

        // ------------------------------------------------------------------ //
        // 报文抽屉
        // ------------------------------------------------------------------ //
        '实时加密通信报文日志': 'Live encrypted traffic log',
        '清空': 'Clear',
        '发送指令 (TX)': 'Send (TX)',
        '收到回执 (RX)': 'Receive (RX)',
        '纯 JS 兜底（非安全上下文）': 'pure JS fallback (insecure context)',

        // ------------------------------------------------------------------ //
        // 版本更新
        // ------------------------------------------------------------------ //
        '发现新版本': 'Update available',
        '国内加速下载': 'Download (CN proxy)',
        '从 GitHub 下载': 'Download from GitHub',
        '跳过本次版本': 'Skip this version',
        '检查更新': 'Check for updates',
        '检查更新失败': 'Update check failed',
        '连不上 GitHub，稍后再试。': 'Could not reach GitHub. Try again later.',
        '已是最新版本': 'You are up to date',
        '这个版本没有写更新说明。': 'No release notes for this version.',
        '当前 {version}': 'Current {version}',
        '{version} 就是当前最新版本。': '{version} is the latest version.',
        '正在检查…': 'Checking…',
        '重试': 'Retry',
        '已跳过 {version}，下一版再提醒': 'Skipped {version} — we will remind you next time',

        // ------------------------------------------------------------------ //
        // 关于与外观抽屉
        // ------------------------------------------------------------------ //
        '躺在床上的电脑遥控器。手机和电脑在同一局域网内直连，不经过云端。':
            'A computer remote for when you are lying down. Phone and computer talk directly over your LAN — nothing goes through a cloud.',
        '外观': 'Appearance',
        '跟随系统': 'System',
        '浅色': 'Light',
        '深色': 'Dark',
        '语言': 'Language',
        '中文': '中文',
        '当前设备': 'Current computer',
        '暂无设备': 'No computer',
        '客户端版本': 'App version',
        '服务端版本': 'Server version',
        '未连接': 'not connected',
        '联系邮箱': 'Email',
        '复制邮箱': 'Copy email',
        '邮箱已复制': 'Email copied',
        '邮箱：{mail}': 'Email: {mail}',

        // ------------------------------------------------------------------ //
        // 通用按钮与首次启动教程
        // ------------------------------------------------------------------ //
        '关闭': 'Close',
        '取消': 'Cancel',
        '确认执行': 'Confirm',
        '确认执行此操作？': 'Run this action?',
        '此操作将直接作用于目标电脑，请确认当前没有未保存的工作。':
            'This runs directly on the target computer. Make sure nothing you need is unsaved.',
        '浏览器': 'Browser',
        '点标题打开关于：切换浅色/深色、看设备与版本、检查更新。':
            'Tap the title for About: theme, device and versions, update check.',
        '点它会弹出配对窗口。电脑右下角托盘图标右键「配对新手机」，扫码或记下 6 位口令，回来填进去。':
            'Opens the pairing window. Right-click the tray icon on the computer, choose “Pair new phone”, then scan the code or type the 6-digit PIN here.',
        '托盘右键「打开编辑器」把命令做成卡片，手机上就多一个按钮：':
            'Right-click the tray icon → “Open editor” to turn commands into cards:',
        '锁屏、睡眠、关机、重启': 'Lock, sleep, shut down, restart',
        '打开电脑里的任意程序': 'Launch any program on the computer',
        '跑脚本，输出实时传回手机': 'Run scripts and stream the output back to the phone',
        '开关和滑块也能做成卡片': 'Toggles and sliders work as cards too',
        '危险动作强制二次确认': 'Risky actions always ask for confirmation',
        '我已经了解啦': 'Got it',
    };
})(window);
