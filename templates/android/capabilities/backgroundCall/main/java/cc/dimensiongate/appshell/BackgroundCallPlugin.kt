package cc.dimensiongate.appshell

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.provider.Settings
import android.webkit.WebView
import androidx.activity.result.ActivityResult
import androidx.core.content.ContextCompat
import androidx.core.content.edit
import androidx.core.net.toUri
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import java.lang.ref.WeakReference
import kotlinx.coroutines.*

/** Native overlay companion for the generic BackgroundCall bridge. */
@CapacitorPlugin(name = "BackgroundCall")
class BackgroundCallPlugin : Plugin() {
    private val acceptedLabelKeys = setOf("card", "restore", "expand", "self", "micOn", "micOff", "tooFrequent", "switching")
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val backgroundCallPreferences by lazy { context.getSharedPreferences("appshell-background-call", Context.MODE_PRIVATE) }
    private var permissionPending = false
    private var foreground = true
    private var webView = WeakReference<WebView>(null)
    private val host: Activity get() = activity

    override fun load() {
        webView = WeakReference(bridge.webView)
        val owner = WeakReference(this)
        BackgroundCallService.readCameraFrame = { callback ->
            val view = owner.get()?.webView?.get()
            if (view == null) callback(null)
            else view.evaluateJavascript("window.__appshellBackgroundCallFrame?.() ?? null", callback)
        }
        BackgroundCallService.onAction = { action -> owner.get()?.let { plugin ->
            plugin.host.runOnUiThread { plugin.notifyListeners("action", JSObject().put("action", action)) }
        } }
        BackgroundCallService.onError = { message -> owner.get()?.let { plugin ->
            plugin.host.runOnUiThread { plugin.notifyListeners("error", JSObject().put("message", message)) }
        } }
        BackgroundCallService.onMediaSessionChanged = { active -> owner.get()?.let { plugin ->
            if (!plugin.foreground) {
                if (active) plugin.webView.get()?.onResume() else plugin.webView.get()?.onPause()
            }
        } }
    }

    override fun handleOnResume() {
        super.handleOnResume()
        foreground = true
        BackgroundCallService.background = false
        BackgroundCallService.instance?.update()
        if (Settings.canDrawOverlays(context)) backgroundCallPreferences.edit { putInt("denials", 0) }
    }

    override fun handleOnStop() {
        super.handleOnStop()
        foreground = false
        BackgroundCallService.background = true
        BackgroundCallService.instance?.update()
        // Keep the WebView alive only while the user has enabled the native companion.
        if (BackgroundCallService.ready && BackgroundCallService.state?.active == true) webView.get()?.onResume()
    }

    override fun handleOnDestroy() {
        BackgroundCallService.onAction = null
        BackgroundCallService.onError = null
        BackgroundCallService.onMediaSessionChanged = null
        BackgroundCallService.state = null
        BackgroundCallService.readCameraFrame = null
        BackgroundCallService.stopping = BackgroundCallService.instance != null
        BackgroundCallService.ready = false
        webView.clear()
        context.stopService(Intent(context, BackgroundCallService::class.java))
        scope.cancel()
    }

    @PluginMethod
    fun permission(call: PluginCall) { call.resolve(backgroundCallPermission()) }

    private fun backgroundCallPermission(): JSObject {
        val granted = Settings.canDrawOverlays(context)
        val denials = if (granted) 0 else backgroundCallPreferences.getInt("denials", 0).coerceIn(0, 2)
        if (granted) backgroundCallPreferences.edit { putInt("denials", 0) }
        return JSObject()
            .put("status", BackgroundCallPolicy.status(granted, denials))
            .put("denials", denials)
            .put("platform", "android")
            .put("kind", "overlay")
    }

    @PluginMethod
    fun requestPermission(call: PluginCall) {
        if (backgroundCallPermission().getString("status") != "prompt") {
            call.resolve(backgroundCallPermission())
            return
        }
        if (permissionPending) { call.reject("Overlay permission request is already in progress"); return }
        val intent = backgroundCallSettingsIntent()
        if (intent == null) { call.reject("Unable to open overlay permission settings"); return }
        permissionPending = true
        runCatching { startActivityForResult(call, intent, "onPermissionResult") }.onFailure {
            permissionPending = false
            call.reject("Unable to open overlay permission settings")
        }
    }

    @ActivityCallback
    private fun onPermissionResult(call: PluginCall?, result: ActivityResult) {
        if (permissionPending) {
            permissionPending = false
            val denials = BackgroundCallPolicy.returned(Settings.canDrawOverlays(context), backgroundCallPreferences.getInt("denials", 0))
            backgroundCallPreferences.edit { putInt("denials", denials) }
        }
        call?.resolve(backgroundCallPermission())
    }

    private fun backgroundCallSettingsIntent(): Intent? {
        val overlay = Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, "package:${context.packageName}".toUri())
        if (overlay.resolveActivity(context.packageManager) != null) return overlay
        return Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, "package:${context.packageName}".toUri())
            .takeIf { it.resolveActivity(context.packageManager) != null }
    }

    @PluginMethod
    fun openSettings(call: PluginCall) {
        val intent = backgroundCallSettingsIntent()
        if (intent == null) { call.resolve(JSObject().put("opened", false)); return }
        runCatching { host.startActivity(intent) }
            .onSuccess { call.resolve(JSObject().put("opened", true)) }
            .onFailure { call.resolve(JSObject().put("opened", false)) }
    }

    @PluginMethod
    fun setState(call: PluginCall) {
        val state = runCatching { backgroundCallState(call.getObject("state")) }.getOrNull()
        if (state == null) { call.reject("Invalid background call state"); return }
        if (!state.active) { stop(call); return }
        if (state.name.codePointCount(0, state.name.length) > 256 ||
            state.micLabel.codePointCount(0, state.micLabel.length) > 64 ||
            (state.avatar?.length ?: 0) > 512 * 1024 ||
            state.cameraId?.let { it.isEmpty() || it.toByteArray(Charsets.UTF_8).size > 256 } == true) {
            call.reject("Invalid background call state")
            return
        }
        if (!Settings.canDrawOverlays(context)) { call.reject("Overlay permission is required"); return }
        host.runOnUiThread {
            if (BackgroundCallService.stopping) { call.reject("Background call is stopping; try again"); return@runOnUiThread }
            val service = BackgroundCallService.instance
            if (service != null && !BackgroundCallPolicy.canAcceptState(BackgroundCallService.stopping, BackgroundCallService.ready, BackgroundCallService.failure)) {
                call.reject(BackgroundCallService.failure ?: "Background call is not ready; try again")
                return@runOnUiThread
            }
            BackgroundCallService.state = state
            if (service != null) {
                if (service.acceptState()) call.resolve(JSObject().put("ready", true))
                else call.reject(BackgroundCallService.failure ?: "Background call is not ready; try again")
                return@runOnUiThread
            }
            if (!foreground) {
                BackgroundCallService.state = null
                call.reject("Return to the app before enabling background call")
                return@runOnUiThread
            }
            BackgroundCallService.ready = false
            BackgroundCallService.failure = null
            val started = runCatching { ContextCompat.startForegroundService(context, Intent(context, BackgroundCallService::class.java)) }
            if (started.isFailure) {
                BackgroundCallService.state = null
                call.reject("System did not allow background call to start; try again")
                return@runOnUiThread
            }
            scope.launch {
                val ready = withTimeoutOrNull(5000) {
                    while (!BackgroundCallService.ready && BackgroundCallService.failure == null && BackgroundCallService.state?.active == true) delay(20)
                    BackgroundCallPolicy.canAcceptState(BackgroundCallService.stopping, BackgroundCallService.ready, BackgroundCallService.failure)
                } == true
                if (ready) call.resolve(JSObject().put("ready", true))
                else {
                    BackgroundCallService.stopping = BackgroundCallService.instance != null
                    BackgroundCallService.state = null
                    context.stopService(Intent(context, BackgroundCallService::class.java))
                    call.reject(BackgroundCallService.failure ?: "Background call failed to start")
                }
            }
        }
    }

    @PluginMethod
    fun stop(call: PluginCall) {
        host.runOnUiThread {
            BackgroundCallService.stopping = true
            BackgroundCallService.ready = false
            BackgroundCallService.state = null
            context.stopService(Intent(context, BackgroundCallService::class.java))
            scope.launch {
                val stopped = withTimeoutOrNull(2000) { while (BackgroundCallService.instance != null) delay(20); true } == true
                if (stopped) {
                    BackgroundCallService.stopping = false
                    call.resolve(JSObject().put("stopped", true))
                } else {
                    val message = "Background call failed to stop; try again"
                    BackgroundCallService.failure = message
                    runCatching { BackgroundCallService.onError?.invoke(message) }
                    call.reject(message)
                }
            }
        }
    }

    private fun backgroundCallState(json: JSObject?): BackgroundCallState {
        requireNotNull(json)
        return BackgroundCallState().apply {
            active = json.getBoolean("active")
            micOn = json.optBoolean("micOn", false)
            micEnabled = json.optBoolean("micEnabled", false)
            micLabel = json.optString("micLabel", micLabel)
            avatar = json.optString("avatar").takeIf { json.has("avatar") && !json.isNull("avatar") }
            avatarColor = json.optString("avatarColor").takeIf { json.has("avatarColor") && !json.isNull("avatarColor") }
            name = json.optString("name", "")
            cameraId = json.optString("cameraId").takeIf { json.has("cameraId") && !json.isNull("cameraId") }
            val rawLabels = json.optJSONObject("labels")
            if (rawLabels != null) {
                val iterator = rawLabels.keys()
                while (iterator.hasNext()) {
                    val key = iterator.next()
                    val value = rawLabels.optString(key)
                    if (acceptedLabelKeys.contains(key) && value.length <= 64) labels[key] = value
                }
            }
        }
    }
}
