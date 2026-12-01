package cc.dimensiongate.appshell;

import android.Manifest;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.pm.PackageManager;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 保存文件到系统下载目录（iOS / 桌面 / 鸿蒙同名同语义）。
 * API 29+ 走 MediaStore Downloads；更低版本写公共 Downloads 目录（需要声明过的存储权限）。
 */
@CapacitorPlugin(
    name = "FileSaver",
    permissions = { @Permission(alias = "storage", strings = { Manifest.permission.WRITE_EXTERNAL_STORAGE }) }
)
public class FileSaverPlugin extends Plugin {
    private final ExecutorService io = Executors.newSingleThreadExecutor();

    @Override
    protected void handleOnDestroy() {
        io.shutdownNow();
    }

    @PluginMethod
    public void save(PluginCall call) {
        String name = call.getString("name");
        String mime = call.getString("mime");
        String data = call.getString("data");
        if (name == null || name.trim().isEmpty() || mime == null || mime.trim().isEmpty()
                || data == null || data.isEmpty()) {
            call.reject("name, mime and data are required", "INVALID_ARGUMENT");
            return;
        }
        final String filename = FileNames.sanitize(name, "download");
        final String resolvedMime = mime;
        final byte[] bytes;
        try {
            bytes = Base64.decode(data, Base64.DEFAULT);
        } catch (IllegalArgumentException error) {
            call.reject("data must be base64", "INVALID_ARGUMENT");
            return;
        }
        if (bytes.length == 0) {
            call.reject("data is empty", "INVALID_ARGUMENT");
            return;
        }
        // API 29+ 走 MediaStore，不需要存储权限；更低版本先申请（Manifest 里该权限只在 ≤28 生效）。
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q && getPermissionState("storage") != PermissionState.GRANTED) {
            requestPermissionForAlias("storage", call, "storagePermission");
            return;
        }
        io.execute(() -> {
            try {
                String path = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                    ? saveWithMediaStore(getContext(), filename, resolvedMime, bytes)
                    : saveLegacy(getContext(), filename, resolvedMime, bytes);
                call.resolve(new JSObject().put("path", path));
            } catch (SecurityException error) {
                call.reject("Storage permission is required", "PERMISSION_DENIED");
            } catch (Exception error) {
                call.reject("Unable to save file", "FAILED");
            }
        });
    }

    @PermissionCallback
    private void storagePermission(PluginCall call) {
        if (getPermissionState("storage") == PermissionState.GRANTED) save(call);
        else call.reject("Storage permission is required", "PERMISSION_DENIED");
    }

    private static String saveWithMediaStore(Context context, String name, String mime, byte[] bytes) throws IOException {
        ContentResolver resolver = context.getContentResolver();
        ContentValues values = new ContentValues();
        values.put(MediaStore.Downloads.DISPLAY_NAME, name);
        values.put(MediaStore.Downloads.MIME_TYPE, mime);
        values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
        values.put(MediaStore.Downloads.IS_PENDING, 1);
        Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
        if (uri == null) throw new IOException("Downloads insert failed");
        try (OutputStream output = resolver.openOutputStream(uri)) {
            if (output == null) throw new IOException("Downloads stream unavailable");
            output.write(bytes);
            ContentValues published = new ContentValues();
            published.put(MediaStore.Downloads.IS_PENDING, 0);
            resolver.update(uri, published, null, null);
            return uri.toString();
        } catch (Exception error) {
            resolver.delete(uri, null, null);
            if (error instanceof IOException) throw (IOException) error;
            throw new IOException("Downloads write failed", error);
        }
    }

    @SuppressWarnings("deprecation")
    private static String saveLegacy(Context context, String name, String mime, byte[] bytes) throws IOException {
        if (context.checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) != PackageManager.PERMISSION_GRANTED) {
            throw new SecurityException("Storage permission is required");
        }
        File directory = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
        if (!directory.exists() && !directory.mkdirs()) throw new IOException("Downloads directory unavailable");
        File file = new File(directory, name);
        int sequence = 1;
        while (file.exists()) {
            String extension = "";
            int dot = name.lastIndexOf('.');
            if (dot > 0 && dot < name.length() - 1) extension = name.substring(dot);
            String base = dot > 0 ? name.substring(0, dot) : name;
            file = new File(directory, base + " (" + sequence++ + ")" + extension);
        }
        try (OutputStream output = new FileOutputStream(file)) {
            output.write(bytes);
        }
        MediaScannerConnection.scanFile(context, new String[]{ file.getAbsolutePath() },
            new String[]{ mime }, null);
        return file.getAbsolutePath();
    }
}
