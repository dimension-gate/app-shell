package cc.dimensiongate.appshell;

import android.Manifest;
import android.app.Activity;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.util.Base64;

import androidx.activity.result.ActivityResult;
import androidx.core.content.FileProvider;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 图片 / 视频选择（iOS / 桌面 / 鸿蒙同名同语义）。
 * 相册优先系统 Photo Picker（API 33+，无需权限），否则 ACTION_OPEN_DOCUMENT。
 */
@CapacitorPlugin(
    name = "ImagePicker",
    permissions = { @Permission(alias = "camera", strings = { Manifest.permission.CAMERA }) }
)
public class ImagePickerPlugin extends Plugin {
    private static final int MAX_LIMIT = 9;
    private final ExecutorService io = Executors.newSingleThreadExecutor();
    private final Map<String, String> pendingCamera = new HashMap<>();

    @Override
    protected void handleOnDestroy() {
        io.shutdownNow();
    }

    @PluginMethod
    public void pick(PluginCall call) {
        String source = call.getString("source", "library");
        String mediaType = call.getString("mediaType", "image");
        Integer requested = PluginArgs.intValue(call, "limit");
        int limit = requested == null ? 1 : requested;
        if (!"library".equals(source) && !"camera".equals(source)) {
            call.reject("source must be library or camera", "INVALID_ARGUMENT");
            return;
        }
        if (!"image".equals(mediaType) && !"video".equals(mediaType) && !"any".equals(mediaType)) {
            call.reject("mediaType must be image, video or any", "INVALID_ARGUMENT");
            return;
        }
        if (limit < 1 || limit > MAX_LIMIT) {
            call.reject("limit must be between 1 and " + MAX_LIMIT, "INVALID_ARGUMENT");
            return;
        }
        if ("camera".equals(source)) {
            if (limit != 1) {
                call.reject("camera source only supports limit 1", "INVALID_ARGUMENT");
                return;
            }
            if (getPermissionState("camera") != PermissionState.GRANTED) {
                requestPermissionForAlias("camera", call, "cameraPermission");
                return;
            }
            openCamera(call);
            return;
        }
        openLibrary(call, limit, mediaType);
    }

    @PermissionCallback
    private void cameraPermission(PluginCall call) {
        if (getPermissionState("camera") == PermissionState.GRANTED) openCamera(call);
        else call.reject("Camera permission is required", "PERMISSION_DENIED");
    }

    private void openCamera(PluginCall call) {
        try {
            File directory = new File(getContext().getCacheDir(), "appshell-camera");
            if (!directory.isDirectory() && !directory.mkdirs()) throw new IOException("cache unavailable");
            File file = new File(directory, "camera-" + System.currentTimeMillis() + ".jpg");
            Uri output = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", file);
            Intent intent = new Intent(MediaStore.ACTION_IMAGE_CAPTURE)
                .putExtra(MediaStore.EXTRA_OUTPUT, output)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
            synchronized (pendingCamera) {
                pendingCamera.put(call.getCallbackId(), file.getAbsolutePath());
            }
            startActivityForResult(call, intent, "cameraResult");
        } catch (Exception error) {
            call.reject("Unable to open camera", "FAILED");
        }
    }

    @ActivityCallback
    private void cameraResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        String path;
        synchronized (pendingCamera) {
            path = pendingCamera.remove(call.getCallbackId());
        }
        if (result.getResultCode() != Activity.RESULT_OK || path == null) {
            delete(path);
            call.resolve(new JSObject().put("files", new JSArray()));
            return;
        }
        final String filePath = path;
        io.execute(() -> {
            try {
                File file = new File(filePath);
                byte[] bytes = readFile(file);
                JSObject entry = new JSObject()
                    .put("name", file.getName())
                    .put("mime", "image/jpeg")
                    .put("size", bytes.length)
                    .put("data", Base64.encodeToString(bytes, Base64.NO_WRAP));
                JSArray files = new JSArray();
                files.put(entry);
                call.resolve(new JSObject().put("files", files));
            } catch (Exception error) {
                call.reject("Unable to read captured photo", "FAILED");
            } finally {
                delete(filePath);
            }
        });
    }

    private void openLibrary(PluginCall call, int limit, String mediaType) {
        Intent intent;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && "image".equals(mediaType)) {
            intent = new Intent(MediaStore.ACTION_PICK_IMAGES);
            if (limit > 1) intent.putExtra(MediaStore.EXTRA_PICK_IMAGES_MAX, limit);
        } else {
            intent = new Intent(Intent.ACTION_OPEN_DOCUMENT)
                .addCategory(Intent.CATEGORY_OPENABLE)
                .setType(mimeType(mediaType));
            if (limit > 1) intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
        }
        startActivityForResult(call, intent, "libraryResult");
    }

    @ActivityCallback
    private void libraryResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Intent data = result.getData();
        if (result.getResultCode() != Activity.RESULT_OK || data == null) {
            call.resolve(new JSObject().put("files", new JSArray()));
            return;
        }
        List<Uri> uris = new ArrayList<>();
        ClipData clip = data.getClipData();
        if (clip != null) {
            for (int i = 0; i < clip.getItemCount(); i++) {
                Uri uri = clip.getItemAt(i).getUri();
                if (uri != null) uris.add(uri);
            }
        } else if (data.getData() != null) {
            uris.add(data.getData());
        }
        Integer requested = PluginArgs.intValue(call, "limit");
        int limit = requested == null ? 1 : Math.min(requested, MAX_LIMIT);
        if (uris.size() > limit) uris = new ArrayList<>(uris.subList(0, limit));
        final List<Uri> selected = uris;
        io.execute(() -> {
            JSArray files = new JSArray();
            try {
                ContentResolver resolver = getContext().getContentResolver();
                for (Uri uri : selected) files.put(readUri(resolver, uri));
                call.resolve(new JSObject().put("files", files));
            } catch (Exception error) {
                call.reject("Unable to read selected files", "FAILED");
            }
        });
    }

    private static JSObject readUri(ContentResolver resolver, Uri uri) throws IOException {
        String name = null;
        long size = -1L;
        try (Cursor cursor = resolver.query(uri, new String[]{ OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE },
                null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int nameIndex = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                int sizeIndex = cursor.getColumnIndex(OpenableColumns.SIZE);
                if (nameIndex >= 0 && !cursor.isNull(nameIndex)) name = cursor.getString(nameIndex);
                if (sizeIndex >= 0 && !cursor.isNull(sizeIndex)) size = cursor.getLong(sizeIndex);
            }
        } catch (Exception ignored) {
            // 有些 provider 不实现查询，退回直接用 URI 读
        }
        byte[] bytes;
        try (InputStream input = resolver.openInputStream(uri)) {
            if (input == null) throw new IOException("stream unavailable");
            bytes = readAll(input);
        }
        String mime = resolver.getType(uri);
        if (name == null || name.trim().isEmpty()) name = "picked-" + System.currentTimeMillis();
        if (size < 0) size = bytes.length;
        return new JSObject()
            .put("name", name)
            .put("mime", mime == null ? "application/octet-stream" : mime)
            .put("size", size)
            .put("data", Base64.encodeToString(bytes, Base64.NO_WRAP));
    }

    private static byte[] readFile(File file) throws IOException {
        try (InputStream input = new FileInputStream(file)) {
            return readAll(input);
        }
    }

    private static byte[] readAll(InputStream input) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buffer = new byte[8192];
        int read;
        while ((read = input.read(buffer)) != -1) out.write(buffer, 0, read);
        return out.toByteArray();
    }

    private static String mimeType(String mediaType) {
        if ("video".equals(mediaType)) return "video/*";
        if ("any".equals(mediaType)) return "*/*";
        return "image/*";
    }

    private static void delete(String path) {
        if (path == null) return;
        //noinspection ResultOfMethodCallIgnored
        new File(path).delete();
    }
}
