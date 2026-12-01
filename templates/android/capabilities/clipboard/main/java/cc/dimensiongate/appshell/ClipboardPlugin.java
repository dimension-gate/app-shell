package cc.dimensiongate.appshell;

import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ContentResolver;
import android.content.Context;
import android.net.Uri;
import android.util.Base64;

import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** 剪贴板（iOS / 桌面 / 鸿蒙同名同语义）。文本直接进系统剪贴板，图片落到缓存再以 content URI 放入。 */
@CapacitorPlugin(name = "Clipboard")
public class ClipboardPlugin extends Plugin {
    private final ExecutorService io = Executors.newSingleThreadExecutor();

    private ClipboardManager manager() {
        return (ClipboardManager) getContext().getSystemService(Context.CLIPBOARD_SERVICE);
    }

    @PluginMethod
    public void writeText(PluginCall call) {
        String text = call.getString("text");
        if (text == null) {
            call.reject("text is required", "INVALID_ARGUMENT");
            return;
        }
        getBridge().executeOnMainThread(() -> {
            ClipboardManager clipboard = manager();
            if (clipboard == null) {
                call.reject("Clipboard is unavailable", "UNSUPPORTED");
                return;
            }
            clipboard.setPrimaryClip(ClipData.newPlainText(AppShellConfig.APP_NAME, text));
            call.resolve(new JSObject().put("ok", true));
        });
    }

    @PluginMethod
    public void readText(PluginCall call) {
        getBridge().executeOnMainThread(() -> {
            JSObject result = new JSObject();
            ClipboardManager clipboard = manager();
            if (clipboard == null || !clipboard.hasPrimaryClip() || clipboard.getPrimaryClip() == null
                    || clipboard.getPrimaryClip().getItemCount() == 0) {
                result.put("text", "");
                call.resolve(result);
                return;
            }
            ClipData.Item item = clipboard.getPrimaryClip().getItemAt(0);
            CharSequence text = item == null ? null : item.coerceToText(getContext());
            result.put("text", text == null ? "" : text.toString());
            call.resolve(result);
        });
    }

    @PluginMethod
    public void writeImage(PluginCall call) {
        String data = call.getString("data");
        String mime = call.getString("mime", "image/png");
        if (data == null || data.isEmpty()) {
            call.reject("data is required", "INVALID_ARGUMENT");
            return;
        }
        if (mime == null || mime.isEmpty()) mime = "image/png";
        final String resolvedMime = mime;
        io.execute(() -> {
            final Uri uri;
            try {
                byte[] bytes = Base64.decode(data, Base64.DEFAULT);
                if (bytes.length == 0) throw new IOException("empty image");
                File directory = new File(getContext().getCacheDir(), "appshell-clipboard");
                if (!directory.isDirectory() && !directory.mkdirs()) throw new IOException("cache unavailable");
                File file = new File(directory, "clipboard-" + System.currentTimeMillis()
                    + "." + extension(resolvedMime));
                try (OutputStream out = new FileOutputStream(file)) {
                    out.write(bytes);
                }
                uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", file);
            } catch (Exception error) {
                call.reject("Unable to read image", "INVALID_ARGUMENT");
                return;
            }
            getBridge().executeOnMainThread(() -> {
                ClipboardManager clipboard = manager();
                if (clipboard == null) {
                    call.reject("Clipboard is unavailable", "UNSUPPORTED");
                    return;
                }
                ClipData clip = ClipData.newUri(getContext().getContentResolver(), AppShellConfig.APP_NAME, uri);
                clipboard.setPrimaryClip(clip);
                call.resolve(new JSObject().put("ok", true));
            });
        });
    }

    @PluginMethod
    public void readImage(PluginCall call) {
        getBridge().executeOnMainThread(() -> {
            ClipboardManager clipboard = manager();
            Uri uri = null;
            if (clipboard != null && clipboard.hasPrimaryClip() && clipboard.getPrimaryClip() != null
                    && clipboard.getPrimaryClip().getItemCount() > 0) {
                ClipData.Item item = clipboard.getPrimaryClip().getItemAt(0);
                if (item != null) uri = item.getUri();
            }
            if (uri == null) {
                call.resolve(new JSObject().put("data", JSONObject.NULL).put("mime", JSONObject.NULL));
                return;
            }
            final Uri source = uri;
            io.execute(() -> {
                try {
                    String mime = getContext().getContentResolver().getType(source);
                    byte[] bytes = readAll(getContext().getContentResolver(), source);
                    JSObject result = new JSObject();
                    result.put("data", Base64.encodeToString(bytes, Base64.NO_WRAP));
                    result.put("mime", mime == null ? "image/png" : mime);
                    call.resolve(result);
                } catch (Exception error) {
                    call.reject("Unable to read image", "FAILED");
                }
            });
        });
    }

    private static byte[] readAll(ContentResolver resolver, Uri uri) throws IOException {
        try (InputStream input = resolver.openInputStream(uri)) {
            if (input == null) throw new IOException("stream unavailable");
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buffer = new byte[8192];
            int read;
            while ((read = input.read(buffer)) != -1) out.write(buffer, 0, read);
            return out.toByteArray();
        }
    }

    private static String extension(String mime) {
        if ("image/jpeg".equalsIgnoreCase(mime)) return "jpg";
        if ("image/webp".equalsIgnoreCase(mime)) return "webp";
        if ("image/gif".equalsIgnoreCase(mime)) return "gif";
        return "png";
    }

    @Override
    protected void handleOnDestroy() {
        io.shutdownNow();
    }
}
