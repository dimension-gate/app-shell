package cc.dimensiongate.appshell;

import android.app.Activity;
import android.Manifest;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.ActivityCallback;

import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.List;
import java.util.Locale;

@CapacitorPlugin(name = "AppControl")
public class AppControlPlugin extends Plugin {
    static final String IMAGE_RELATIVE_PATH = Environment.DIRECTORY_PICTURES + "/" + AppShellConfig.STORAGE_DIR;
    // 冷启动 / onNewIntent 收到的深链先入队，Web 调 takePendingLinks() 时一次性取走并清空。
    private static final Deque<String> pendingLinks = new ArrayDeque<>();
    private static final int MAX_PENDING_LINKS = 32;
    private static final int MAX_SHARE_FILES = 10;

    static void enqueueLink(Intent intent) {
        if (intent == null) return;
        String link = intent.getDataString();
        if (link == null || link.isEmpty() || link.getBytes(StandardCharsets.UTF_8).length > 4096) return;
        // 只接受配置里声明过的 scheme；其它 App 的隐式 Intent 不能往网页注入链接。
        Uri uri;
        try {
            uri = Uri.parse(link);
        } catch (IllegalArgumentException error) {
            return;
        }
        String scheme = uri.getScheme();
        if (scheme == null) return;
        boolean declared = false;
        for (String allowed : AppShellConfig.LINK_SCHEMES) {
            if (allowed.equalsIgnoreCase(scheme)) {
                declared = true;
                break;
            }
        }
        if (!declared) return;
        synchronized (pendingLinks) {
            pendingLinks.addLast(link);
            while (pendingLinks.size() > MAX_PENDING_LINKS) pendingLinks.removeFirst();
        }
    }

    @PluginMethod
    public void getInfo(PluginCall call) {
        JSObject info = new JSObject();
        info.put("appVersion", AppShellConfig.VERSION_NAME);
        info.put("build", AppShellConfig.VERSION_CODE);
        info.put("platform", "android");
        info.put("osVersion", Build.VERSION.RELEASE == null ? "" : Build.VERSION.RELEASE);
        String arch = Build.SUPPORTED_ABIS != null && Build.SUPPORTED_ABIS.length > 0
            ? Build.SUPPORTED_ABIS[0] : Build.CPU_ABI;
        info.put("arch", arch == null ? "" : arch);
        info.put("deviceModel", Build.MODEL == null || Build.MODEL.isEmpty() ? JSONObject.NULL : Build.MODEL);
        call.resolve(info);
    }

    @PluginMethod
    public void takePendingLinks(PluginCall call) {
        List<String> links = new ArrayList<>();
        synchronized (pendingLinks) {
            links.addAll(pendingLinks);
            pendingLinks.clear();
        }
        JSArray array = new JSArray();
        for (String link : links) {
            array.put(new JSObject().put("kind", "url").put("value", link));
        }
        call.resolve(new JSObject().put("links", array));
    }

    @PluginMethod
    public void share(PluginCall call) {
        String text = call.getString("text");
        String url = call.getString("url");
        JSArray files = call.getArray("files");
        if (text == null && url == null && (files == null || files.length() == 0)) {
            call.reject("at least one of text, url or files is required", "INVALID_ARGUMENT");
            return;
        }
        if (files != null && files.length() > MAX_SHARE_FILES) {
            call.reject("at most " + MAX_SHARE_FILES + " files", "INVALID_ARGUMENT");
            return;
        }
        final List<SharedFile> shared = new ArrayList<>();
        if (files != null) {
            for (int i = 0; i < files.length(); i++) {
                JSONObject entry;
                try {
                    entry = files.getJSONObject(i);
                } catch (Exception error) {
                    call.reject("files entries must be objects", "INVALID_ARGUMENT");
                    return;
                }
                String name = entry.optString("name", null);
                String mime = entry.optString("mime", null);
                String data = entry.optString("data", null);
                if (name == null || mime == null || data == null || data.isEmpty()) {
                    call.reject("each file needs name, mime and data", "INVALID_ARGUMENT");
                    return;
                }
                try {
                    shared.add(new SharedFile(FileNames.sanitize(name, "share-file"), mime,
                        Base64.decode(data, Base64.DEFAULT)));
                } catch (IllegalArgumentException error) {
                    call.reject("file data must be base64", "INVALID_ARGUMENT");
                    return;
                }
            }
        }
        String body = text;
        if (url != null && !url.isEmpty()) body = body == null || body.isEmpty() ? url : body + "\n" + url;
        final String sharedText = body;
        new Thread(() -> {
            final Intent send;
            try {
                send = buildShareIntent(shared, sharedText);
            } catch (Exception error) {
                call.reject("Unable to prepare share", "FAILED");
                return;
            }
            getActivity().runOnUiThread(() -> {
                try {
                    startActivityForResult(call, Intent.createChooser(send, null)
                        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION), "shareContentResult");
                } catch (ActivityNotFoundException error) {
                    call.reject("System sharing is unavailable", "UNSUPPORTED");
                }
            });
        }).start();
    }

    @ActivityCallback
    private void shareContentResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        call.resolve(new JSObject().put("shared", result.getResultCode() != Activity.RESULT_CANCELED));
    }

    private Intent buildShareIntent(List<SharedFile> files, String text) throws IOException {
        Intent send;
        if (files.isEmpty()) {
            send = new Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text);
        } else {
            File directory = new File(getContext().getCacheDir(), "appshell-share");
            File[] stale = directory.listFiles();
            if (stale != null) for (File file : stale) //noinspection ResultOfMethodCallIgnored
                file.delete();
            if (!directory.isDirectory() && !directory.mkdirs()) throw new IOException("cache unavailable");
            List<Uri> uris = new ArrayList<>();
            String mime = files.get(0).mime;
            for (int i = 0; i < files.size(); i++) {
                SharedFile shared = files.get(i);
                File file = new File(directory, i + "-" + shared.name);
                try (OutputStream out = new FileOutputStream(file)) {
                    out.write(shared.data);
                }
                uris.add(androidx.core.content.FileProvider.getUriForFile(
                    getContext(), getContext().getPackageName() + ".fileprovider", file));
                if (!shared.mime.equals(mime)) mime = "*/*";
            }
            if (uris.size() == 1) {
                send = new Intent(Intent.ACTION_SEND).setType(mime).putExtra(Intent.EXTRA_STREAM, uris.get(0));
            } else {
                send = new Intent(Intent.ACTION_SEND_MULTIPLE).setType(mime)
                    .putParcelableArrayListExtra(Intent.EXTRA_STREAM, new ArrayList<>(uris));
            }
            ClipData clip = ClipData.newRawUri(AppShellConfig.APP_NAME, uris.get(0));
            for (int i = 1; i < uris.size(); i++) clip.addItem(new ClipData.Item(uris.get(i)));
            send.setClipData(clip);
            send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        }
        send.putExtra(Intent.EXTRA_SUBJECT, AppShellConfig.APP_NAME);
        if (text != null && !text.isEmpty()) send.putExtra(Intent.EXTRA_TEXT, text);
        return send;
    }

    private static final class SharedFile {
        final String name;
        final String mime;
        final byte[] data;

        SharedFile(String name, String mime, byte[] data) {
            this.name = name;
            this.mime = mime;
            this.data = data;
        }
    }

    @PluginMethod
    public void shareText(PluginCall call) {
        String text = call.getString("text");
        if (text == null || text.trim().isEmpty()) {
            call.reject("Share text is required");
            return;
        }
        Intent send = new Intent(Intent.ACTION_SEND)
            .setType("text/plain")
            .putExtra(Intent.EXTRA_SUBJECT, call.getString("title", AppShellConfig.APP_NAME))
            .putExtra(Intent.EXTRA_TEXT, text);
        getActivity().runOnUiThread(() -> {
            try {
                startActivityForResult(call, Intent.createChooser(send, null), "shareResult");
            } catch (ActivityNotFoundException error) {
                call.reject("System sharing is unavailable");
            }
        });
    }

    @ActivityCallback
    private void shareResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        JSObject response = new JSObject();
        response.put("cancelled", result.getResultCode() == Activity.RESULT_CANCELED);
        call.resolve(response);
    }

    /** Open a user-provided URL in the platform browser/dialer; never load it in the WebView. */
    @PluginMethod
    public void openUrl(PluginCall call) {
        String raw = call.getString("url");
        Uri uri;
        try {
            uri = raw == null ? null : Uri.parse(raw);
        } catch (IllegalArgumentException error) {
            uri = null;
        }
        String scheme = uri == null || uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
        boolean web = "https".equals(scheme) || "http".equals(scheme);
        boolean direct = "tel".equals(scheme) || "mailto".equals(scheme);
        boolean valid = raw != null && raw.getBytes(StandardCharsets.UTF_8).length <= 4096 && uri != null
            && (web || direct)
            && (!web || (uri.getHost() != null && uri.getUserInfo() == null))
            && (!direct || (uri.getSchemeSpecificPart() != null && !uri.getSchemeSpecificPart().isEmpty()));
        if (!valid) {
            call.reject("url must use https, http, tel or mailto", "INVALID_ARGUMENT");
            return;
        }
        Intent intent = new Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE);
        try {
            if (intent.resolveActivity(getContext().getPackageManager()) == null) {
                call.resolve(new JSObject().put("opened", false));
                return;
            }
            getActivity().startActivity(intent);
            call.resolve(new JSObject().put("opened", true));
        } catch (ActivityNotFoundException error) {
            call.resolve(new JSObject().put("opened", false));
        }
    }

    @PluginMethod
    public void saveImage(PluginCall call) {
        String encoded = call.getString("data");
        if (encoded == null || encoded.trim().isEmpty()) {
            call.reject("Image data is required");
            return;
        }
        final byte[] bytes;
        try {
            bytes = Base64.decode(encoded, Base64.DEFAULT);
        } catch (IllegalArgumentException error) {
            call.reject("Invalid image data");
            return;
        }
        if (bytes.length == 0) {
            call.reject("Image data is empty");
            return;
        }
        String filename = imageFilename(call.getString("filename"));
        new Thread(() -> {
            try {
                Uri uri = writeImage(filename, bytes);
                JSObject response = new JSObject();
                response.put("uri", uri.toString());
                call.resolve(response);
            } catch (Exception error) {
                call.reject("Unable to save image");
            }
        }).start();
    }

    /**
     * 把一张 PNG 交给系统分享面板（微信、相册、其他应用）。Android 的 WebView 没有 Web Share API，
     * 图片分享只能走原生：写进应用缓存目录，经 FileProvider 以只读临时授权发出去。
     */
    @PluginMethod
    public void shareImage(PluginCall call) {
        String encoded = call.getString("data");
        if (encoded == null || encoded.trim().isEmpty()) {
            call.reject("Image data is required");
            return;
        }
        final byte[] bytes;
        try {
            bytes = Base64.decode(encoded, Base64.DEFAULT);
        } catch (IllegalArgumentException error) {
            call.reject("Invalid image data");
            return;
        }
        if (bytes.length == 0) {
            call.reject("Image data is empty");
            return;
        }
        String filename = imageFilename(call.getString("filename"));
        String title = call.getString("title", AppShellConfig.APP_NAME);
        new Thread(() -> {
            final Uri uri;
            try {
                File directory = new File(getContext().getCacheDir(), "appshell-share");
                // 只留这一次要分享的图：上一次的接收方早已读完
                File[] stale = directory.listFiles();
                if (stale != null) for (File file : stale) //noinspection ResultOfMethodCallIgnored
                    file.delete();
                if (!directory.mkdirs() && !directory.isDirectory()) throw new IOException("cache directory unavailable");
                File file = new File(directory, filename);
                try (OutputStream out = new FileOutputStream(file)) {
                    out.write(bytes);
                }
                uri = androidx.core.content.FileProvider.getUriForFile(
                    getContext(), getContext().getPackageName() + ".fileprovider", file);
            } catch (Exception error) {
                call.reject("Unable to prepare image");
                return;
            }
            Intent send = new Intent(Intent.ACTION_SEND)
                .setType("image/png")
                .putExtra(Intent.EXTRA_STREAM, uri)
                .putExtra(Intent.EXTRA_SUBJECT, title)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            send.setClipData(android.content.ClipData.newRawUri(title, uri));
            Intent chooser = Intent.createChooser(send, null).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            getActivity().runOnUiThread(() -> {
                try {
                    startActivityForResult(call, chooser, "shareResult");
                } catch (ActivityNotFoundException error) {
                    call.reject("System sharing is unavailable");
                }
            });
        }).start();
    }

    static String imageFilename(String raw) {
        String filename = FileNames.sanitize(raw, AppShellConfig.APP_NAME + "-summary.png");
        if (!filename.toLowerCase().endsWith(".png")) filename += ".png";
        return FileNames.truncateKeepingExtension(filename, FileNames.MAX_NAME_LENGTH);
    }

    private Uri writeImage(String filename, byte[] bytes) throws IOException {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            return writeModernImage(filename, bytes);
        }
        if (getContext().checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE)
                != PackageManager.PERMISSION_GRANTED) {
            throw new SecurityException("Storage permission is required");
        }
        File directory = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES), AppShellConfig.STORAGE_DIR);
        if (!directory.exists() && !directory.mkdirs()) throw new IOException("Image directory unavailable");
        File file = new File(directory, filename);
        int sequence = 1;
        while (file.exists()) file = new File(directory, imageFilename(FileNames.baseName(filename) + " (" + sequence++ + ").png"));
        try (OutputStream stream = new FileOutputStream(file)) {
            stream.write(bytes);
        }
        MediaScannerConnection.scanFile(getContext(), new String[]{file.getAbsolutePath()}, new String[]{"image/png"}, null);
        return Uri.fromFile(file);
    }

    private Uri writeModernImage(String filename, byte[] bytes) throws IOException {
        ContentResolver resolver = getContext().getContentResolver();
        ContentValues values = new ContentValues();
        values.put(MediaStore.Images.Media.DISPLAY_NAME, filename);
        values.put(MediaStore.Images.Media.MIME_TYPE, "image/png");
        values.put(MediaStore.Images.Media.RELATIVE_PATH, IMAGE_RELATIVE_PATH);
        values.put(MediaStore.Images.Media.IS_PENDING, 1);
        Uri uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values);
        if (uri == null) throw new IOException("Image insert failed");
        try {
            OutputStream stream = resolver.openOutputStream(uri);
            if (stream == null) throw new IOException("Image stream unavailable");
            try (OutputStream output = stream) {
                output.write(bytes);
            }
            ContentValues published = new ContentValues();
            published.put(MediaStore.Images.Media.IS_PENDING, 0);
            resolver.update(uri, published, null, null);
            return uri;
        } catch (Exception error) {
            resolver.delete(uri, null, null);
            if (error instanceof IOException) throw (IOException) error;
            throw new IOException("Image write failed", error);
        }
    }

    @PluginMethod
    public void exitApp(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            call.resolve();
            getActivity().finishAndRemoveTask();
        });
    }
}
