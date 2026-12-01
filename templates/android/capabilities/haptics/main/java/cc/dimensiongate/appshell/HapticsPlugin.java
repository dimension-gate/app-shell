package cc.dimensiongate.appshell;

import android.content.Context;
import android.os.Build;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.os.VibratorManager;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** 触感反馈（仅 Android / iOS）。Android 用系统 Vibrator / VibrationEffect。 */
@CapacitorPlugin(name = "Haptics")
public class HapticsPlugin extends Plugin {
    @PluginMethod
    public void impact(PluginCall call) {
        String style = call.getString("style");
        long duration;
        if ("light".equals(style)) duration = 20L;
        else if ("medium".equals(style)) duration = 40L;
        else if ("heavy".equals(style)) duration = 60L;
        else {
            call.reject("style must be light, medium or heavy", "INVALID_ARGUMENT");
            return;
        }
        vibrate(call, duration, VibrationEffect.DEFAULT_AMPLITUDE);
    }

    @PluginMethod
    public void notification(PluginCall call) {
        String type = call.getString("type");
        long[] pattern;
        if ("success".equals(type)) pattern = new long[]{ 0L, 20L, 80L, 30L };
        else if ("warning".equals(type)) pattern = new long[]{ 0L, 30L, 60L, 30L };
        else if ("error".equals(type)) pattern = new long[]{ 0L, 40L, 60L, 40L, 60L, 50L };
        else {
            call.reject("type must be success, warning or error", "INVALID_ARGUMENT");
            return;
        }
        final long[] waveform = pattern;
        getBridge().executeOnMainThread(() -> {
            Vibrator vibrator = vibrator();
            if (vibrator == null || !vibrator.hasVibrator()) {
                call.reject("Vibration is unavailable", "UNSUPPORTED");
                return;
            }
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    vibrator.vibrate(VibrationEffect.createWaveform(waveform, -1));
                } else {
                    vibrator.vibrate(waveform, -1);
                }
                call.resolve(new JSObject().put("ok", true));
            } catch (Exception error) {
                call.reject("Unable to vibrate", "FAILED");
            }
        });
    }

    @PluginMethod
    public void vibrate(PluginCall call) {
        Long requested = PluginArgs.longValue(call, "durationMs");
        if (requested == null || requested < 1 || requested > 2000) {
            call.reject("durationMs must be between 1 and 2000", "INVALID_ARGUMENT");
            return;
        }
        vibrate(call, requested, VibrationEffect.DEFAULT_AMPLITUDE);
    }

    private void vibrate(PluginCall call, long duration, int amplitude) {
        getBridge().executeOnMainThread(() -> {
            Vibrator vibrator = vibrator();
            if (vibrator == null || !vibrator.hasVibrator()) {
                call.reject("Vibration is unavailable", "UNSUPPORTED");
                return;
            }
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    vibrator.vibrate(VibrationEffect.createOneShot(duration, amplitude));
                } else {
                    vibrator.vibrate(duration);
                }
                call.resolve(new JSObject().put("ok", true));
            } catch (Exception error) {
                call.reject("Unable to vibrate", "FAILED");
            }
        });
    }

    private Vibrator vibrator() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            VibratorManager manager = (VibratorManager) getContext().getSystemService(Context.VIBRATOR_MANAGER_SERVICE);
            return manager == null ? null : manager.getDefaultVibrator();
        }
        return (Vibrator) getContext().getSystemService(Context.VIBRATOR_SERVICE);
    }
}
