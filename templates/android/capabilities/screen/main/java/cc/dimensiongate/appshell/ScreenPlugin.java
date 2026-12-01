package cc.dimensiongate.appshell;

import android.app.Activity;
import android.content.pm.ActivityInfo;
import android.view.Window;
import android.view.WindowManager;

import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** 屏幕控制（Android / iOS / 桌面 / 鸿蒙同名同语义）：常亮、方向、全屏。 */
@CapacitorPlugin(name = "Screen")
public class ScreenPlugin extends Plugin {
    @PluginMethod
    public void setKeepAwake(PluginCall call) {
        Object enabled = call.getData().opt("enabled");
        if (!(enabled instanceof Boolean)) {
            call.reject("enabled must be a boolean", "INVALID_ARGUMENT");
            return;
        }
        final boolean keep = (Boolean) enabled;
        getBridge().executeOnMainThread(() -> {
            Activity activity = getActivity();
            if (activity == null) {
                call.reject("Activity is unavailable", "FAILED");
                return;
            }
            if (keep) activity.getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            else activity.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            call.resolve(new JSObject().put("ok", true));
        });
    }

    @PluginMethod
    public void setOrientation(PluginCall call) {
        String orientation = call.getString("orientation");
        final int requested;
        if ("portrait".equals(orientation)) requested = ActivityInfo.SCREEN_ORIENTATION_PORTRAIT;
        else if ("landscape".equals(orientation)) requested = ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE;
        else if ("auto".equals(orientation)) requested = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED;
        else {
            call.reject("orientation must be portrait, landscape or auto", "INVALID_ARGUMENT");
            return;
        }
        getBridge().executeOnMainThread(() -> {
            Activity activity = getActivity();
            if (activity == null) {
                call.reject("Activity is unavailable", "FAILED");
                return;
            }
            activity.setRequestedOrientation(requested);
            call.resolve(new JSObject().put("ok", true));
        });
    }

    @PluginMethod
    public void setFullscreen(PluginCall call) {
        Object enabled = call.getData().opt("enabled");
        if (!(enabled instanceof Boolean)) {
            call.reject("enabled must be a boolean", "INVALID_ARGUMENT");
            return;
        }
        final boolean fullscreen = (Boolean) enabled;
        getBridge().executeOnMainThread(() -> {
            Activity activity = getActivity();
            if (activity == null) {
                call.reject("Activity is unavailable", "FAILED");
                return;
            }
            Window window = activity.getWindow();
            WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(window, window.getDecorView());
            if (fullscreen) {
                controller.hide(WindowInsetsCompat.Type.systemBars());
                controller.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            } else {
                controller.show(WindowInsetsCompat.Type.systemBars());
            }
            call.resolve(new JSObject().put("ok", true));
        });
    }
}
