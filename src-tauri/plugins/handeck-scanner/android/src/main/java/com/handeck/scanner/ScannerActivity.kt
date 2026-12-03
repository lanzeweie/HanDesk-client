package com.handeck.scanner

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Bundle
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.util.Size
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.widget.FrameLayout
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import com.google.zxing.BarcodeFormat
import com.google.zxing.BinaryBitmap
import com.google.zxing.DecodeHintType
import com.google.zxing.MultiFormatReader
import com.google.zxing.NotFoundException
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.common.HybridBinarizer
import java.util.EnumMap
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

/**
 * 扫码取景页：后置摄像头预览 + ZXing 只解 QR_CODE。
 *
 * 结果交回 [ScannerPlugin]：
 *  - 扫到内容：RESULT_OK + [EXTRA_TEXT]
 *  - 权限或相机出问题：RESULT_CANCELED + [EXTRA_ERROR]（错误码，中文提示在前端）
 *  - 用户按返回键：什么都不带，插件侧 resolve 成 null
 *
 * 只用 ZXing core（纯 Java），不碰 ML Kit：国行机没有 Google Play 服务，
 * 官方 barcode-scanner 插件那条 `play-services-mlkit-barcode-scanning` 在这儿直接废掉。
 */
class ScannerActivity : AppCompatActivity() {

    companion object {
        const val EXTRA_TEXT = "text"
        const val EXTRA_ERROR = "error"

        private const val REQUEST_CAMERA = 41

        private const val BACKGROUND = "#191B1F"
    }

    private lateinit var previewView: PreviewView
    private lateinit var analysisExecutor: ExecutorService
    private val reader = MultiFormatReader()

    // 每帧都复用同一块缓冲：720p 的 Y 平面是 921KB，20fps 下每帧新建就是每秒 18MB 垃圾，
    // 一路 GC 下来相机预览会明显发顿，识别反而更慢。
    private var lumaBuffer = ByteArray(0)
    private var rotatedBuffer = ByteArray(0)
    private var rowBuffer = ByteArray(0)

    @Volatile
    private var finished = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)

        // 只认二维码：配对串本来就是二维码，放开其它格式只会拖慢解码。
        val hints = EnumMap<DecodeHintType, Any>(DecodeHintType::class.java)
        hints[DecodeHintType.POSSIBLE_FORMATS] = listOf(BarcodeFormat.QR_CODE)
        hints[DecodeHintType.TRY_HARDER] = true
        reader.setHints(hints)

        analysisExecutor = Executors.newSingleThreadExecutor()

        previewView = PreviewView(this).apply {
            implementationMode = PreviewView.ImplementationMode.COMPATIBLE
        }
        setContentView(buildLayout())

        if (hasCameraPermission()) {
            startCamera()
        } else {
            ActivityCompat.requestPermissions(
                this,
                arrayOf(Manifest.permission.CAMERA),
                REQUEST_CAMERA,
            )
        }
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<out String>,
        grantResults: IntArray,
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode != REQUEST_CAMERA) return
        if (grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED) {
            startCamera()
        } else {
            fail("camera_permission_denied")
        }
    }

    override fun onDestroy() {
        super.onDestroy()
        analysisExecutor.shutdown()
    }

    // ------------------------------------------------------------------ #
    // 界面
    // ------------------------------------------------------------------ #

    private fun buildLayout(): View {
        val root = FrameLayout(this)
        root.setBackgroundColor(Color.parseColor(BACKGROUND))
        root.addView(
            previewView,
            FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT,
            ),
        )

        val metrics = resources.displayMetrics
        val frameSide = (minOf(metrics.widthPixels, metrics.heightPixels) * 0.66f).toInt()
        val frame = View(this).apply {
            background = GradientDrawable().apply {
                setColor(Color.TRANSPARENT)
                cornerRadius = dp(22f).toFloat()
                setStroke(dp(2f), Color.WHITE)
            }
        }
        root.addView(frame, FrameLayout.LayoutParams(frameSide, frameSide, Gravity.CENTER))

        val hint = TextView(this).apply {
            text = "对准电脑上的二维码"
            setTextColor(Color.WHITE)
            textSize = 14f
        }
        root.addView(
            hint,
            FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.WRAP_CONTENT,
                FrameLayout.LayoutParams.WRAP_CONTENT,
                Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL,
            ).apply { bottomMargin = dp(96f) },
        )

        val close = TextView(this).apply {
            text = "关闭"
            setTextColor(Color.WHITE)
            textSize = 14f
            gravity = Gravity.CENTER
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#2FFFFFFF"))
                cornerRadius = dp(20f).toFloat()
            }
            setOnClickListener { finish() }
        }
        root.addView(
            close,
            FrameLayout.LayoutParams(dp(72f), dp(40f), Gravity.TOP or Gravity.START).apply {
                topMargin = dp(48f)
                leftMargin = dp(16f)
            },
        )

        return root
    }

    private fun dp(value: Float): Int = (value * resources.displayMetrics.density).toInt()

    // ------------------------------------------------------------------ #
    // 相机
    // ------------------------------------------------------------------ #

    private fun hasCameraPermission(): Boolean =
        ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) ==
            PackageManager.PERMISSION_GRANTED

    private fun startCamera() {
        val providerFuture = ProcessCameraProvider.getInstance(this)
        providerFuture.addListener({
            if (finished || isFinishing) return@addListener
            try {
                val preview = Preview.Builder().build().also {
                    it.setSurfaceProvider(previewView.surfaceProvider)
                }

                // setTargetResolution 在 CameraX 1.4+ 被标了 deprecated，但它仍然可用，
                // 换成 ResolutionSelector 只是多一层对象，这里没必要。
                @Suppress("DEPRECATION")
                val analysis = ImageAnalysis.Builder()
                    .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                    .setTargetResolution(Size(1280, 720))
                    .build()
                analysis.setAnalyzer(analysisExecutor) { image -> analyze(image) }

                val provider = providerFuture.get()
                provider.unbindAll()
                provider.bindToLifecycle(
                    this,
                    CameraSelector.DEFAULT_BACK_CAMERA,
                    preview,
                    analysis,
                )
            } catch (err: Throwable) {
                fail("camera_unavailable")
            }
        }, ContextCompat.getMainExecutor(this))
    }

    private fun analyze(image: ImageProxy) {
        try {
            if (finished) return
            // 不再按固定间隔节流：ImageAnalysis 是 KEEP_ONLY_LATEST + 单线程，
            // 解不过来时 CameraX 自己丢帧。原先 220ms 一帧（≈4.5 次/秒）就是
            // 「二维码明明在框里，还要举好一会儿」的真正原因。
            val text = decode(image) ?: return
            finished = true
            vibrateOnce()
            val data = Intent().putExtra(EXTRA_TEXT, text)
            runOnUiThread {
                setResult(RESULT_OK, data)
                finish()
            }
        } catch (err: Throwable) {
            // 坏帧不该打断扫描，下一帧继续。
        } finally {
            image.close()
        }
    }

    // ------------------------------------------------------------------ #
    // 解码
    // ------------------------------------------------------------------ #

    private fun decode(image: ImageProxy): String? {
        val width = image.width
        val height = image.height
        if (width <= 0 || height <= 0) return null

        val luma = readLuma(image.planes[0], width, height) ?: return null
        val rotated = rotateLuma(luma, width, height, image.imageInfo.rotationDegrees)

        val source = PlanarYUVLuminanceSource(
            rotated.data,
            rotated.width,
            rotated.height,
            0,
            0,
            rotated.width,
            rotated.height,
            false,
        )

        return try {
            reader.decodeWithState(BinaryBitmap(HybridBinarizer(source)))
                .text
                ?.takeIf { it.isNotBlank() }
        } catch (err: NotFoundException) {
            null
        } catch (err: Throwable) {
            null
        } finally {
            reader.reset()
        }
    }

    private class Luma(val data: ByteArray, val width: Int, val height: Int)

    /** 取出 Y 平面。有效行可能带 padding（rowStride > width），要按行搬一次。 */
    private fun readLuma(plane: ImageProxy.PlaneProxy, width: Int, height: Int): ByteArray? {
        if (plane.pixelStride != 1) return null

        val buffer = plane.buffer
        buffer.rewind()

        val size = width * height
        if (lumaBuffer.size != size) lumaBuffer = ByteArray(size)
        val data = lumaBuffer
        val rowStride = plane.rowStride

        if (rowStride == width) {
            if (buffer.remaining() < data.size) return null
            buffer.get(data, 0, data.size)
            return data
        }

        if (rowBuffer.size != rowStride) rowBuffer = ByteArray(rowStride)
        val row = rowBuffer
        var offset = 0
        for (y in 0 until height) {
            val available = buffer.remaining()
            if (available <= 0) return null
            val length = minOf(rowStride, available)
            buffer.get(row, 0, length)
            val copy = minOf(width, length)
            System.arraycopy(row, 0, data, offset, copy)
            offset += width
        }
        return data
    }

    /** 把 Y 平面转正：CameraX 给的帧是传感器方向，竖屏手机常见 90°。 */
    private fun rotateLuma(data: ByteArray, width: Int, height: Int, degrees: Int): Luma {
        val normalized = ((degrees % 360) + 360) % 360
        if (normalized == 0) return Luma(data, width, height)

        if (rotatedBuffer.size != data.size) rotatedBuffer = ByteArray(data.size)
        val output = rotatedBuffer

        if (normalized == 180) {
            for (index in data.indices) {
                output[data.size - 1 - index] = data[index]
            }
            return Luma(output, width, height)
        }

        val newWidth = height
        for (y in 0 until height) {
            for (x in 0 until width) {
                val value = data[y * width + x]
                val target = if (normalized == 90) {
                    x * newWidth + (height - 1 - y)
                } else {
                    (width - 1 - x) * newWidth + y
                }
                output[target] = value
            }
        }
        return Luma(output, newWidth, width)
    }

    // ------------------------------------------------------------------ #
    // 收尾
    // ------------------------------------------------------------------ #

    private fun fail(code: String) {
        if (finished || isFinishing) return
        finished = true
        setResult(RESULT_CANCELED, Intent().putExtra(EXTRA_ERROR, code))
        finish()
    }

    private fun vibrateOnce() {
        try {
            val vibrator = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val manager =
                    getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as VibratorManager
                manager.defaultVibrator
            } else {
                @Suppress("DEPRECATION")
                getSystemService(Context.VIBRATOR_SERVICE) as Vibrator
            }

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                vibrator.vibrate(
                    VibrationEffect.createOneShot(24, VibrationEffect.DEFAULT_AMPLITUDE),
                )
            } else {
                @Suppress("DEPRECATION")
                vibrator.vibrate(24)
            }
        } catch (err: Throwable) {
            // 震动只是手感，没有就算了。
        }
    }
}
