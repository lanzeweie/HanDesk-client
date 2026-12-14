package com.handeck.scanner

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.wifi.WifiManager
import android.util.Log
import android.webkit.WebView
import androidx.activity.result.ActivityResult
import androidx.appcompat.app.AppCompatActivity
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin

/**
 * 扫码插件的 Kotlin 端。命令名是 [scanQr]，Rust 侧用 `run_mobile_plugin("scanQr", ())` 转过来。
 *
 * 另外在这里顺手持有 Wi-Fi 组播锁：mDNS 查询的回包是 224.0.0.251 的组播，
 * 没有 MulticastLock，多数 Android 机型的 Wi-Fi 芯片会把它直接丢掉，
 * 表现就是「扫描局域网」永远是空列表。
 *
 * 锁跟着「前台」走：`PluginHandle.loaded` 一旦置位就不会再调 `load()`，
 * 所以 Activity 重建后必须靠 `onResume` 重新拿锁；切后台就放掉，别让组播包
 * 把待机的手机唤醒。
 *
 * 返回三态：
 *  - `{ "text": "..." }` 扫到了
 *  - `{ "error": "<错误码>" }` 权限/相机出问题
 *  - `null` 用户取消
 */
@TauriPlugin
class ScannerPlugin(private val activity: Activity) : Plugin(activity) {

    private val multicastLock: WifiManager.MulticastLock? by lazy {
        runCatching {
            (activity.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager)
                ?.createMulticastLock("handeck-mdns")
                ?.apply { setReferenceCounted(false) }
        }.getOrNull()
    }

    private fun acquireMulticast() {
        runCatching {
            multicastLock?.let { if (!it.isHeld) it.acquire() }
        }.onFailure {
            Log.w(TAG, "MulticastLock 获取失败，mDNS 可能收不到组播", it)
        }
    }

    private fun releaseMulticast() {
        if (multicastLock == null) return
        runCatching {
            multicastLock?.let { if (it.isHeld) it.release() }
        }.onFailure {
            Log.w(TAG, "MulticastLock 释放失败", it)
        }
    }

    override fun load(webView: WebView) {
        acquireMulticast()
    }

    override fun onResume(activity: AppCompatActivity) {
        acquireMulticast()
    }

    override fun onStop(activity: AppCompatActivity) {
        releaseMulticast()
    }

    override fun onDestroy(activity: AppCompatActivity) {
        releaseMulticast()
    }

    @Command
    fun scanQr(invoke: Invoke) {
        val intent = Intent(activity, ScannerActivity::class.java)
        startActivityForResult(invoke, intent, "onScanResult")
    }

    private companion object {
        const val TAG = "HandeckScanner"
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
