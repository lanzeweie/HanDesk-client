package com.handeck.scanner

import android.app.Activity
import android.content.Intent
import androidx.activity.result.ActivityResult
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin

/**
 * 扫码插件的 Kotlin 端。命令名是 [scanQr]，Rust 侧用 `run_mobile_plugin("scanQr", ())` 转过来。
 *
 * 返回三态：
 *  - `{ "text": "..." }` 扫到了
 *  - `{ "error": "<错误码>" }` 权限/相机出问题
 *  - `null` 用户取消
 */
@TauriPlugin
class ScannerPlugin(private val activity: Activity) : Plugin(activity) {

    @Command
    fun scanQr(invoke: Invoke) {
        val intent = Intent(activity, ScannerActivity::class.java)
        startActivityForResult(invoke, intent, "onScanResult")
    }

    @ActivityCallback
    private fun onScanResult(invoke: Invoke, result: ActivityResult) {
        val data = result.data

        if (result.resultCode == Activity.RESULT_OK && data != null) {
            val text = data.getStringExtra(ScannerActivity.EXTRA_TEXT)
            if (!text.isNullOrBlank()) {
                val payload = JSObject()
                payload.put("text", text)
                invoke.resolve(payload)
                return
            }
        }

        val error = data?.getStringExtra(ScannerActivity.EXTRA_ERROR)
        if (!error.isNullOrBlank()) {
            val payload = JSObject()
            payload.put("error", error)
            invoke.resolve(payload)
            return
        }

        invoke.resolve()
    }
}
