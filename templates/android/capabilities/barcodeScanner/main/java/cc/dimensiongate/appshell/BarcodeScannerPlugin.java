package cc.dimensiongate.appshell;

import android.Manifest;
import android.content.Intent;

import androidx.activity.result.ActivityResult;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import com.google.zxing.integration.android.IntentIntegrator;
import com.google.zxing.integration.android.IntentResult;
import com.journeyapps.barcodescanner.CaptureActivity;

/** 条码扫描（仅 Android / iOS）。Android 用 ZXing Embedded，取景 Activity 由能力片段登记。 */
@CapacitorPlugin(
    name = "BarcodeScanner",
    permissions = { @Permission(alias = "camera", strings = { Manifest.permission.CAMERA }) }
)
public class BarcodeScannerPlugin extends Plugin {
    @PluginMethod
    public void scan(PluginCall call) {
        if (getPermissionState("camera") != PermissionState.GRANTED) {
            requestPermissionForAlias("camera", call, "cameraPermission");
            return;
        }
        startScan(call);
    }

    @PermissionCallback
    private void cameraPermission(PluginCall call) {
        if (getPermissionState("camera") == PermissionState.GRANTED) startScan(call);
        else call.reject("Camera permission is required", "PERMISSION_DENIED");
    }

    private void startScan(PluginCall call) {
        try {
            IntentIntegrator integrator = new IntentIntegrator(getActivity());
            integrator.setCaptureActivity(CaptureActivity.class);
            integrator.setDesiredBarcodeFormats(IntentIntegrator.ALL_CODE_TYPES);
            integrator.setPrompt("");
            integrator.setBeepEnabled(false);
            integrator.setOrientationLocked(false);
            integrator.setBarcodeImageEnabled(false);
            if (PluginArgs.booleanValue(call, "torch", false)) integrator.setTorchEnabled(true);
            Intent intent = integrator.createScanIntent();
            startActivityForResult(call, intent, "scanResult");
        } catch (Exception error) {
            call.reject("Unable to start scanner", "FAILED");
        }
    }

    @ActivityCallback
    private void scanResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        IntentResult parsed = IntentIntegrator.parseActivityResult(result.getResultCode(), result.getData());
        if (parsed == null || parsed.getContents() == null) {
            call.reject("Scan cancelled", "CANCELLED");
            return;
        }
        String format = parsed.getFormatName();
        call.resolve(new JSObject()
            .put("text", parsed.getContents())
            .put("format", format == null ? "UNKNOWN" : format));
    }
}
