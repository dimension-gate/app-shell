package cc.dimensiongate.appshell;

import android.app.Activity;
import android.view.WindowManager;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * 隐私屏（Android / iOS / 桌面 / 鸿蒙同名同语义）。Android 用 FLAG_SECURE 阻止截屏与录屏。
 * 系统不提供「是否正在被采集」的可靠信号，因此 Android 侧不产生 captureChanged 事件（监听器仍然可用）。
 */
@CapacitorPlugin(name = "PrivacyScreen")
public class PrivacyScreenPlugin extends Plugin {
    @PluginMethod
    public void setEnabled(PluginCall call) {
        Object enabled = call.getData().opt("enabled");
        if (!(enabled instanceof Boolean)) {
            call.reject("enabled must be a boolean", "INVALID_ARGUMENT");
            return;
        }
        final boolean secure = (Boolean) enabled;
        getBridge().executeOnMainThread(() -> {
            Activity activity = getActivity();
            if (activity == null) {
                call.reject("Activity is unavailable", "FAILED");
                return;
            }
            if (secure) activity.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
            else activity.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
            call.resolve(new JSObject().put("ok", true));
        });
    }
}
