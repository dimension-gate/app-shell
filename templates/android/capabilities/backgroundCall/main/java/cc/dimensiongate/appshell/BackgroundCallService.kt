package cc.dimensiongate.appshell

import android.Manifest
import android.app.KeyguardManager
import android.app.NotificationChannel
import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.content.pm.ServiceInfo
import android.content.pm.PackageManager
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import android.util.Base64
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.WindowManager
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.content.res.AppCompatResources
import androidx.core.app.NotificationCompat
import androidx.core.graphics.ColorUtils
import androidx.core.content.ContextCompat
import cc.dimensiongate.appshell.R
import java.lang.ref.WeakReference
import org.json.JSONObject
import kotlin.math.abs

class BackgroundCallState {
    var active = false
    var micOn = false
    var micEnabled = false
    var micLabel = "Turn microphone off"
    var avatar: String? = null
    var avatarColor: String? = null
    var name = ""
    var cameraId: String? = null
    val labels = mutableMapOf<String, String>()
}

/** Match the page card: swipe toward a docked edge to fold, away from it to unfold. */
internal fun backgroundCallCardCollapsed(collapsed: Boolean, left: Boolean, atEdge: Boolean, dx: Float, dy: Float, threshold: Float): Boolean {
    if (abs(dx) < threshold || abs(dx) <= abs(dy) * 1.5f) return collapsed
    val intoEdge = if (left) dx < 0 else dx > 0
    return if (collapsed) intoEdge else atEdge && intoEdge
}

internal fun backgroundCallCardLeft(x: Int, width: Int, screenWidth: Int) = x + width / 2 < screenWidth / 2

internal fun backgroundCallMicClickAllowed(pending: Boolean, lastClickAt: Long?, now: Long) =
    !pending && (lastClickAt == null || now - lastClickAt >= 500)

internal fun backgroundCallMicSuppressionMessage(pending: Boolean, lastClickAt: Long?, lastToastAt: Long?, now: Long,
    labels: Map<String, String> = emptyMap()): String? {
    if (backgroundCallMicClickAllowed(pending, lastClickAt, now) || (lastToastAt != null && now - lastToastAt < 2000)) return null
    return if (lastClickAt != null && now - lastClickAt < 500) labels["tooFrequent"] ?: "Too many clicks; try again"
    else labels["switching"] ?: "Switching microphone; try again"
}

/** Displays controls only; the page remains the sole media owner. */
class BackgroundCallService : Service() {
    companion object {
        private var current = WeakReference<BackgroundCallService>(null)
        val instance: BackgroundCallService? get() = current.get()
        @Volatile var state: BackgroundCallState? = null
        @Volatile var background = false
        @Volatile var ready = false
        @Volatile var stopping = false
        @Volatile var failure: String? = null
        var onAction: ((String) -> Unit)? = null
        var onError: ((String) -> Unit)? = null
        var onMediaSessionChanged: ((Boolean) -> Unit)? = null
        var readCameraFrame: (((String?) -> Unit) -> Unit)? = null
    }
    private val handler = Handler(Looper.getMainLooper())
    private val windows by lazy { getSystemService(WINDOW_SERVICE) as WindowManager }
    private val lockScreen by lazy { getSystemService(KEYGUARD_SERVICE) as KeyguardManager }
    private var root: FrameLayout? = null
    private var params: WindowManager.LayoutParams? = null
    private var collapsed = false
    private var micPending = false
    private var lastMicClickAt: Long? = null
    private var lastMicToastAt: Long? = null
    private var micToast: Toast? = null
    private var downX = 0f
    private var downY = 0f
    private var startY = 0
    private var startX = 0
    private var moved = false
    private var pointerId = -1
    private var avatarSource: String? = null
    private var avatarBitmap: android.graphics.Bitmap? = null
    private var notification: Notification? = null
    private var microphoneForeground = false
    private var cameraForeground = false
    private var cameraId: String? = null
    private var cameraEpoch = 0
    private var cameraPending = false
    private var cameraTime: Double? = null
    private var cameraUpdatedAt = 0L
    private var cameraBitmap: android.graphics.Bitmap? = null
    private var cameraView: ImageView? = null
    private val cameraClock = object : Runnable {
        override fun run() {
            if (stopping || state?.active != true) return
            readCamera()
            handler.postDelayed(this, 100)
        }
    }
    private val checkPermission = object : Runnable {
        override fun run() {
            if (update()) handler.postDelayed(this, 2000)
        }
    }
    private val releaseMic = Runnable { micPending = false; update(true) }

    override fun onBind(intent: Intent?): IBinder? = null
    override fun onCreate() { super.onCreate(); current = WeakReference(this) }
    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (stopping || state?.active != true) { stopSelf(); return START_NOT_STICKY }
        if (!Settings.canDrawOverlays(this)) { fail("Overlay permission was disabled; enable it in Settings"); return START_NOT_STICKY }
        try {
            val manager = getSystemService(NOTIFICATION_SERVICE) as NotificationManager
            if (Build.VERSION.SDK_INT >= 26) manager.createNotificationChannel(NotificationChannel("appshell-background-call", getString(R.string.background_call_notification_channel), NotificationManager.IMPORTANCE_LOW))
            val launch = packageManager.getLaunchIntentForPackage(packageName)?.apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            }
            notification = NotificationCompat.Builder(this, "appshell-background-call")
                .setSmallIcon(android.R.drawable.ic_btn_speak_now)
                .setContentTitle(getString(R.string.background_call_notification_title))
                .setContentText(getString(R.string.background_call_notification_text))
                .setOngoing(true).setOnlyAlertOnce(true)
                .apply { if (launch != null) setContentIntent(PendingIntent.getActivity(this@BackgroundCallService, 7125, launch, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)) }
                .build()
            updateForeground()
            ready = true
            cameraId = state?.cameraId
            onMediaSessionChanged?.invoke(true)
            if (!update()) return START_NOT_STICKY
            handler.removeCallbacks(checkPermission)
            handler.post(checkPermission)
            handler.removeCallbacks(cameraClock); handler.post(cameraClock)
        } catch (error: RuntimeException) {
            fail("System did not allow the background overlay to start; return to the app and try again")
        }
        return START_NOT_STICKY
    }
    private fun microphoneGranted() = ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
    private fun microphoneEnabled() = state?.micEnabled == true && microphoneGranted() && (Build.VERSION.SDK_INT < 30 || microphoneForeground)
    private fun toggleMic() {
        val now = SystemClock.elapsedRealtime()
        if (!microphoneEnabled()) return
        if (!backgroundCallMicClickAllowed(micPending, lastMicClickAt, now)) {
            backgroundCallMicSuppressionMessage(micPending, lastMicClickAt, lastMicToastAt, now, state?.labels ?: emptyMap())?.let { message ->
                lastMicToastAt = now
                micToast?.cancel()
                micToast = Toast.makeText(this, message, Toast.LENGTH_SHORT).also { it.show() }
            }
            return
        }
        lastMicClickAt = now
        micPending = true
        handler.removeCallbacks(releaseMic)
        handler.postDelayed(releaseMic, 2000)
        if (update(true)) onAction?.invoke("toggle-mic")
    }
    private fun updateForeground() {
        val notice = notification ?: return
        // Android 14 cannot newly activate a while-in-use microphone service after leaving the app.
        val microphone = BackgroundCallPolicy.microphoneForeground(microphoneGranted(), background, microphoneForeground)
        val camera = state?.cameraId != null && BackgroundCallPolicy.microphoneForeground(
            ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED, background, cameraForeground)
        if (Build.VERSION.SDK_INT >= 30) {
            val types = ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK or
                (if (Build.VERSION.SDK_INT >= 34) ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE else 0) or
                (if (microphone) ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE else 0) or
                (if (camera) ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA else 0)
            startForeground(7125, notice, types)
        } else if (Build.VERSION.SDK_INT >= 29) startForeground(7125, notice, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
        else startForeground(7125, notice)
        microphoneForeground = microphone
        cameraForeground = camera
    }
    fun acceptState(): Boolean {
        if (!BackgroundCallPolicy.canAcceptState(stopping, ready, failure)) return false
        if (cameraId != state?.cameraId) {
            cameraEpoch++; cameraPending = false; cameraId = state?.cameraId; cameraTime = null
            cameraBitmap = null; cameraView?.setImageDrawable(null); cameraView?.visibility = View.GONE
        }
        return try {
            updateForeground(); micPending = false; handler.removeCallbacks(releaseMic); update(true)
        } catch (error: RuntimeException) { fail("Unable to update microphone state; try again") }
    }
    private fun readCamera() {
        if (cameraBitmap != null && SystemClock.elapsedRealtime() - cameraUpdatedAt > 1500) {
            cameraBitmap = null; cameraView?.setImageDrawable(null); cameraView?.visibility = View.GONE
        }
        val current = state ?: return
        val id = current.cameraId ?: return
        val read = readCameraFrame ?: return
        if (!background || collapsed || lockScreen.isKeyguardLocked || cameraPending) return
        cameraPending = true
        val epoch = cameraEpoch
        read { raw ->
            if (epoch != cameraEpoch) return@read
            cameraPending = false
            if (stopping || state?.active != true || state?.cameraId != id || !background || raw == null || raw.length > 520 * 1024) return@read
            runCatching {
                val frame = JSONObject(raw)
                val time = frame.optDouble("time", Double.NaN)
                if (frame.optString("id") != id || !time.isFinite() || time == cameraTime) return@runCatching
                val image = decodeImage(frame.optString("image")) ?: return@runCatching
                cameraTime = time; cameraUpdatedAt = SystemClock.elapsedRealtime(); cameraBitmap = image
                cameraView?.setImageBitmap(image); cameraView?.visibility = View.VISIBLE
            }
        }
    }
    private fun fail(message: String): Boolean {
        failure = message; ready = false; stopping = true; state = null
        handler.removeCallbacksAndMessages(null); hide()
        runCatching { onMediaSessionChanged?.invoke(false) }
        runCatching { onError?.invoke(message) }
        stopSelf()
        return false
    }
    fun update(refresh: Boolean = false): Boolean {
        if (stopping || state?.active != true) { stopping = true; ready = false; stopSelf(); return false }
        if (!Settings.canDrawOverlays(this)) return fail("Overlay permission was disabled; enable it in Settings")
        if (!background || lockScreen.isKeyguardLocked) { hide(); return true }
        val currentState = state ?: return false
        return try {
          if (root == null) {
            params = WindowManager.LayoutParams(
                dp(128), dp(112),
                if (Build.VERSION.SDK_INT >= 26) WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY else WindowManager.LayoutParams.TYPE_PHONE,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL,
                android.graphics.PixelFormat.TRANSLUCENT,
            ).apply { gravity = Gravity.TOP or Gravity.START; x = resources.displayMetrics.widthPixels - dp(140); y = dp(96) }
            root = FrameLayout(this).apply {
                contentDescription = label(currentState, "card", "Call overlay")
                setOnTouchListener(touch)
                setOnClickListener { if (collapsed) { collapsed = false; drawCard() } }
            }
            if (!drawCard()) return false
            windows.addView(root, params)
          } else if (refresh && !drawCard()) return false
          true
        } catch (error: RuntimeException) { fail("System did not allow the overlay; check permission") }
    }
    private fun hide() {
        root?.let { runCatching { windows.removeViewImmediate(it) } }
        root = null
        cameraView = null
        pointerId = -1
    }
    private val touch = View.OnTouchListener { view, event ->
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                pointerId = event.getPointerId(0); downX = event.rawX; downY = event.rawY
                startX = params?.x ?: 0; startY = params?.y ?: 0; moved = false; true
            }
            MotionEvent.ACTION_MOVE -> {
                if (event.getPointerId(event.actionIndex) != pointerId) return@OnTouchListener true
                val dy = event.rawY - downY
                if (abs(event.rawX - downX) + abs(dy) > ViewConfiguration.get(this).scaledTouchSlop) moved = true
                if (moved) { params?.x = (startX + (event.rawX - downX).toInt()).coerceIn(0, maxX()); params?.y = (startY + dy.toInt()).coerceIn(0, maxY()); updateBounds() }
                true
            }
            MotionEvent.ACTION_UP -> {
                if (event.getPointerId(event.actionIndex) != pointerId) return@OnTouchListener true
                pointerId = -1
                if (moved) {
                    collapsed = backgroundCallCardCollapsed(collapsed, backgroundCallCardLeft(startX, params?.width ?: dp(128), resources.displayMetrics.widthPixels),
                        startX <= dp(12) || startX >= maxX() - dp(12),
                        event.rawX - downX, event.rawY - downY, dp(24).toFloat())
                    snap(); drawCard()
                }
                else view.performClick()
                true
            }
            MotionEvent.ACTION_CANCEL -> { pointerId = -1; true }
            MotionEvent.ACTION_POINTER_UP -> { if (event.getPointerId(event.actionIndex) == pointerId) pointerId = -1; true }
            else -> true
        }
    }
    private fun drawCard(): Boolean {
        val frame = root ?: return false
        val current = state ?: return false
        val left = params?.let { backgroundCallCardLeft(it.x, it.width, resources.displayMetrics.widthPixels) } ?: false
        frame.removeAllViews()
        cameraView = null
        frame.contentDescription = if (collapsed) label(current, "expand", "Expand call") else label(current, "card", "Call overlay")
        val card = FrameLayout(this).apply {
            background = GradientDrawable().apply {
                if (collapsed) {
                    setColor(Color.argb(217, 128, 128, 128))
                    val r = dp(12).toFloat()
                    cornerRadii = if (left) floatArrayOf(0f, 0f, r, r, r, r, 0f, 0f) else floatArrayOf(r, r, 0f, 0f, 0f, 0f, r, r)
                } else {
                    setColor(Color.rgb(237, 243, 241)); cornerRadius = dp(14).toFloat()
                    setStroke(dp(1), Color.argb(26, 20, 32, 38))
                }
            }
            clipToOutline = true
        }
        // The transparent inward strip keeps a 44dp touch target while the 28dp handle stays flush to the edge.
        frame.addView(card, FrameLayout.LayoutParams(if (collapsed) dp(28) else FrameLayout.LayoutParams.MATCH_PARENT,
            FrameLayout.LayoutParams.MATCH_PARENT, if (left) Gravity.LEFT else Gravity.RIGHT))
        if (collapsed) {
            card.addView(ImageView(this).apply {
                setImageResource(R.drawable.appshell_call_chevron)
                rotation = if (left) 180f else 0f
                importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            }, FrameLayout.LayoutParams(dp(32), dp(32), Gravity.CENTER))
        } else {
            val avatar = FrameLayout(this).apply {
                contentDescription = label(current, "restore", "Restore"); setOnClickListener { restore() }; setOnTouchListener(touch)
                background = GradientDrawable().apply { shape = GradientDrawable.OVAL; setColor(Color.WHITE) }
                setPadding(dp(3), dp(3), dp(3), dp(3))
            }
            card.addView(avatar, FrameLayout.LayoutParams(dp(50), dp(50), Gravity.TOP or Gravity.CENTER_HORIZONTAL).apply { topMargin = dp(17) })
            // The web NameAvatar owns the stable name color; native surfaces only mix it for display.
            val tint = current.avatarColor?.takeIf { Regex("^#[0-9a-fA-F]{6}$").matches(it) }?.let { Color.parseColor(it) } ?: Color.rgb(91, 141, 239)
            val circle = GradientDrawable().apply { shape = GradientDrawable.OVAL; setColor(ColorUtils.blendARGB(Color.WHITE, tint, .16f)) }
            val image = avatar(current.avatar)
            val face: View = if (image != null) ImageView(this).apply { setImageBitmap(image); scaleType = ImageView.ScaleType.CENTER_CROP }
            else text(current.name.trim().codePoints().toArray().takeLast(2).joinToString("") { String(Character.toChars(it)) }.ifEmpty { "?" }, 16f).apply {
                setTextColor(ColorUtils.blendARGB(Color.rgb(27, 33, 38), tint, .6f))
                typeface = android.graphics.Typeface.create("sans-serif", android.graphics.Typeface.BOLD)
            }
            face.background = circle; face.clipToOutline = true; face.isClickable = false; face.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            avatar.addView(face, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
            cameraView = ImageView(this).apply {
                setImageBitmap(cameraBitmap); scaleType = ImageView.ScaleType.CENTER_CROP
                visibility = if (current.cameraId != null && cameraBitmap != null) View.VISIBLE else View.GONE
                contentDescription = "${current.name.ifBlank { label(current, "self", "You") }} camera"
                setOnTouchListener(touch); setOnClickListener { restore() }
            }
            card.addView(cameraView, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
            val bar = FrameLayout(this).apply {
                val enabled = microphoneEnabled()
                val micDescription = if (micPending) "Switching microphone" else if (current.micOn) label(current, "micOn", "Mute microphone") else label(current, "micOff", "Unmute microphone")
                contentDescription = "${current.name.ifBlank { label(current, "self", "You") }}, $micDescription"
                setOnTouchListener(touch)
                setOnClickListener { toggleMic() }
                // Keep drag gestures available even when toggling the microphone is unavailable.
                isClickable = enabled
                isFocusable = enabled
                alpha = if (enabled && !micPending) 1f else .5f
            }
            card.addView(bar, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, dp(44), Gravity.BOTTOM))
            bar.addView(View(this).apply {
                background = GradientDrawable().apply { setColor(Color.argb(148, 17, 24, 39)); cornerRadius = dp(6).toFloat() }
                importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            }, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, dp(24), Gravity.BOTTOM).apply {
                leftMargin = dp(7); rightMargin = dp(7); bottomMargin = dp(7)
            })
            bar.addView(text(current.name.ifBlank { label(current, "self", "You") }, 12f).apply {
                setTextColor(Color.WHITE); maxLines = 1; ellipsize = android.text.TextUtils.TruncateAt.END
                importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            }, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, dp(24), Gravity.BOTTOM).apply { leftMargin = dp(36); rightMargin = dp(12); bottomMargin = dp(7) })
            bar.addView(ImageView(this).apply {
                setImageDrawable(AppCompatResources.getDrawable(this@BackgroundCallService, if (current.micOn) R.drawable.appshell_call_mic else R.drawable.appshell_call_mic_off)?.mutate()?.apply {
                    setTint(if (current.micOn) Color.WHITE else Color.rgb(255, 122, 122))
                })
                importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            }, FrameLayout.LayoutParams(dp(14), dp(14), Gravity.BOTTOM or Gravity.START).apply { leftMargin = dp(19); bottomMargin = dp(12) })
        }
        params?.apply { width = dp(if (collapsed) 44 else 128); height = dp(112); y = y.coerceIn(0, maxY()) }
        snap()
        return updateBounds()
    }
    private fun avatar(source: String?): android.graphics.Bitmap? {
        if (source == avatarSource) return avatarBitmap
        avatarSource = source; avatarBitmap = decodeImage(source)
        return avatarBitmap
    }
    private fun decodeImage(source: String?): android.graphics.Bitmap? {
        if (source == null || source.length > 512 * 1024 || !Regex("^data:image/(png|jpeg|webp);base64,").containsMatchIn(source)) return null
        return runCatching {
            val bytes = Base64.decode(source.substringAfter(','), Base64.DEFAULT)
            val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
            if (options.outWidth !in 1..4096 || options.outHeight !in 1..4096) return null
            options.inJustDecodeBounds = false
            options.inSampleSize = maxOf(1, maxOf(options.outWidth, options.outHeight) / 256)
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
        }.getOrNull()
    }
    private fun label(state: BackgroundCallState, key: String, fallback: String) = state.labels[key]?.takeIf { it.isNotBlank() } ?: fallback
    private fun text(value: String, size: Float) = TextView(this).apply { text = value; textSize = size; gravity = Gravity.CENTER; setTextColor(Color.rgb(27, 33, 38)) }
    private fun restore() {
        onAction?.invoke("restore")
        packageManager.getLaunchIntentForPackage(packageName)?.let {
            it.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            runCatching { startActivity(it) }
        }
    }
    private fun maxX() = (resources.displayMetrics.widthPixels - (params?.width ?: dp(128))).coerceAtLeast(0)
    private fun snap() { params?.let { val gap = if (collapsed) 0 else dp(12).coerceAtMost(maxX() / 2); it.x = if (backgroundCallCardLeft(it.x, it.width, resources.displayMetrics.widthPixels)) gap else maxX() - gap } }
    private fun maxY() = (resources.displayMetrics.heightPixels - (params?.height ?: dp(112)) - dp(48)).coerceAtLeast(0)
    private fun updateBounds(): Boolean {
        val view = root?.takeIf { it.isAttachedToWindow } ?: return !stopping
        return try { windows.updateViewLayout(view, params); true }
        catch (error: RuntimeException) { fail("Unable to update the overlay; try again") }
    }
    private fun dp(value: Int) = (value * resources.displayMetrics.density + .5f).toInt()
    override fun onConfigurationChanged(newConfig: Configuration) { super.onConfigurationChanged(newConfig); drawCard() }
    override fun onTaskRemoved(rootIntent: Intent?) { stopping = true; ready = false; state = null; stopSelf() }
    override fun onDestroy() {
        cameraEpoch++; cameraPending = false; cameraBitmap = null
        micToast?.cancel(); micToast = null
        handler.removeCallbacksAndMessages(null); hide(); avatarBitmap = null
        ready = false; current.clear(); state = null; stopping = false
        runCatching { onMediaSessionChanged?.invoke(false) }
        stopForeground(STOP_FOREGROUND_REMOVE)
        super.onDestroy()
    }
}
