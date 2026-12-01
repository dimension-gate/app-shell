package cc.dimensiongate.appshell;

import android.content.Context;
import android.content.pm.PackageManager;

import androidx.biometric.BiometricManager;
import androidx.biometric.BiometricPrompt;
import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.concurrent.atomic.AtomicBoolean;

/** 生物识别（Android / iOS）。Android 用 androidx.biometric，不自己处理指纹 / 人脸差异。 */
@CapacitorPlugin(name = "Biometrics")
public class BiometricsPlugin extends Plugin {
    private static final int AUTHENTICATORS = BiometricManager.Authenticators.BIOMETRIC_STRONG
        | BiometricManager.Authenticators.BIOMETRIC_WEAK;

    @PluginMethod
    public void available(PluginCall call) {
        int result = BiometricManager.from(getContext()).canAuthenticate(AUTHENTICATORS);
        boolean available = result == BiometricManager.BIOMETRIC_SUCCESS;
        call.resolve(new JSObject()
            .put("available", available)
            .put("kind", available ? kind(getContext()) : "none"));
    }

    @PluginMethod
    public void authenticate(PluginCall call) {
        String reason = call.getString("reason");
        if (reason == null || reason.trim().isEmpty()) {
            call.reject("reason is required", "INVALID_ARGUMENT");
            return;
        }
        if (BiometricManager.from(getContext()).canAuthenticate(AUTHENTICATORS) != BiometricManager.BIOMETRIC_SUCCESS) {
            call.reject("Biometric authentication is unavailable", "UNSUPPORTED");
            return;
        }
        BiometricPrompt.PromptInfo.Builder builder = new BiometricPrompt.PromptInfo.Builder()
            .setTitle(call.getString("title", AppShellConfig.APP_NAME))
            .setDescription(reason)
            .setNegativeButtonText(call.getString("cancelLabel", "Cancel"))
            .setAllowedAuthenticators(AUTHENTICATORS);
        String subtitle = call.getString("subtitle");
        if (subtitle != null && !subtitle.isEmpty()) builder.setSubtitle(subtitle);
        BiometricPrompt.PromptInfo info = builder.build();
        call.setKeepAlive(true);
        AtomicBoolean settled = new AtomicBoolean(false);
        BiometricPrompt prompt = new BiometricPrompt(getActivity(), ContextCompat.getMainExecutor(getContext()),
            new BiometricPrompt.AuthenticationCallback() {
                @Override
                public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult result) {
                    if (settled.compareAndSet(false, true)) call.resolve(new JSObject().put("success", true));
                }

                @Override
                public void onAuthenticationError(int errorCode, CharSequence errString) {
                    if (!settled.compareAndSet(false, true)) return;
                    String message = errString == null ? "Authentication failed" : errString.toString();
                    if (errorCode == BiometricPrompt.ERROR_LOCKOUT || errorCode == BiometricPrompt.ERROR_LOCKOUT_PERMANENT) {
                        call.reject(message, "LOCKED_OUT");
                    } else if (errorCode == BiometricPrompt.ERROR_USER_CANCELED
                            || errorCode == BiometricPrompt.ERROR_NEGATIVE_BUTTON
                            || errorCode == BiometricPrompt.ERROR_CANCELED) {
                        call.reject(message, "CANCELLED");
                    } else {
                        call.reject(message, "FAILED");
                    }
                }
            });
        getActivity().runOnUiThread(() -> prompt.authenticate(info));
    }

    private static String kind(Context context) {
        PackageManager manager = context.getPackageManager();
        if (manager.hasSystemFeature(PackageManager.FEATURE_FACE)) return "face";
        if (manager.hasSystemFeature(PackageManager.FEATURE_FINGERPRINT)) return "fingerprint";
        if (manager.hasSystemFeature(PackageManager.FEATURE_IRIS)) return "iris";
        return "none";
    }
}
