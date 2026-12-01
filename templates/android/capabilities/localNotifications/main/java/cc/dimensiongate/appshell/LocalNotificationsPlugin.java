package cc.dimensiongate.appshell;

import android.Manifest;
import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import androidx.core.app.NotificationManagerCompat;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Pattern;

/**
 * 本地通知（iOS / 桌面 / 鸿蒙同名同语义）。Android 用 AlarmManager + BroadcastReceiver：
 * 到点由系统拉起 Receiver 显示通知，不依赖 WebView 存活。不用精确闹钟权限，时间可能被系统对齐推迟。
 */
@CapacitorPlugin(
    name = "LocalNotifications",
    permissions = { @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS }) }
)
public class LocalNotificationsPlugin extends Plugin {
    static final String PREFS = "AppShellLocalNotifications";
    static final String KEY_ITEMS = "items";
    static final String KEY_PENDING_TAP = "pendingTap";
    static final String CHANNEL_ID = "appshell_local_notifications";
    static final String EXTRA_ID = "cc.dimensiongate.appshell.local_notification_id";
    static final String ACTION_FIRE = "cc.dimensiongate.appshell.LOCAL_NOTIFICATION_FIRE";
    static final String ACTION_TAP = "cc.dimensiongate.appshell.LOCAL_NOTIFICATION_TAP";
    static final int MAX_ITEMS = 64;
    static final Pattern ID = Pattern.compile("^[A-Za-z0-9._-]{1,128}$");
    static final Object LOCK = new Object();

    private static volatile LocalNotificationsPlugin current;
    private final ExecutorService io = Executors.newSingleThreadExecutor();

    @Override
    public void load() {
        current = this;
        getBridge().executeOnMainThread(this::deliverPendingTap);
    }

    @Override
    protected void handleOnDestroy() {
        if (current == this) current = null;
        io.shutdownNow();
    }

    @PluginMethod
    public void request(PluginCall call) {
        if (Build.VERSION.SDK_INT >= 33 && getPermissionState("notifications") != PermissionState.GRANTED) {
            requestPermissionForAlias("notifications", call, "permissionResult");
            return;
        }
        call.resolve(new JSObject().put("status", status(getContext())));
    }

    @PermissionCallback
    private void permissionResult(PluginCall call) {
        call.resolve(new JSObject().put("status", status(getContext())));
    }

    static String status(Context context) {
        return NotificationManagerCompat.from(context).areNotificationsEnabled() ? "granted" : "denied";
    }

    @PluginMethod
    public void schedule(PluginCall call) {
        String id = call.getString("id");
        String title = call.getString("title");
        String body = call.getString("body");
        Long at = PluginArgs.longValue(call, "at");
        if (id == null || !ID.matcher(id).matches()) {
            call.reject("id must match [A-Za-z0-9._-]{1,128}", "INVALID_ARGUMENT");
            return;
        }
        if (title == null || body == null) {
            call.reject("title and body are required", "INVALID_ARGUMENT");
            return;
        }
        if (at == null || at <= System.currentTimeMillis()) {
            call.reject("at must be a future epoch time in milliseconds", "INVALID_ARGUMENT");
            return;
        }
        final long when = at;
        io.execute(() -> {
            try {
                synchronized (LOCK) {
                    JSONArray items = read(getContext());
                    if (find(items, id) != null) {
                        call.reject("a notification with this id already exists", "INVALID_ARGUMENT");
                        return;
                    }
                    if (items.length() >= MAX_ITEMS) {
                        call.reject("at most " + MAX_ITEMS + " scheduled notifications", "INVALID_ARGUMENT");
                        return;
                    }
                    JSONObject item = new JSONObject().put("id", id).put("title", title).put("body", body).put("at", when);
                    JSONObject data = call.getObject("data");
                    if (data != null) item.put("data", data);
                    items.put(item);
                    write(getContext(), items);
                }
                scheduleAlarm(getContext(), id, when);
                call.resolve(new JSObject().put("id", id));
            } catch (Exception error) {
                call.reject("Unable to schedule notification", "FAILED");
            }
        });
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        String id = call.getString("id");
        if (id == null || !ID.matcher(id).matches()) {
            call.reject("id must match [A-Za-z0-9._-]{1,128}", "INVALID_ARGUMENT");
            return;
        }
        io.execute(() -> {
            try {
                synchronized (LOCK) {
                    JSONArray items = read(getContext());
                    JSONArray kept = new JSONArray();
                    for (int i = 0; i < items.length(); i++) {
                        JSONObject item = items.optJSONObject(i);
                        if (item == null || !id.equals(item.optString("id"))) kept.put(item);
                    }
                    write(getContext(), kept);
                }
                cancelAlarm(getContext(), id);
                call.resolve(new JSObject().put("ok", true));
            } catch (Exception error) {
                call.reject("Unable to cancel notification", "FAILED");
            }
        });
    }

    @PluginMethod
    public void cancelAll(PluginCall call) {
        io.execute(() -> {
            try {
                JSONArray items = read(getContext());
                for (int i = 0; i < items.length(); i++) {
                    JSONObject item = items.optJSONObject(i);
                    if (item != null) cancelAlarm(getContext(), item.optString("id"));
                }
                synchronized (LOCK) {
                    write(getContext(), new JSONArray());
                }
                call.resolve(new JSObject().put("ok", true));
            } catch (Exception error) {
                call.reject("Unable to cancel notifications", "FAILED");
            }
        });
    }

    @PluginMethod
    public void list(PluginCall call) {
        io.execute(() -> {
            try {
                JSONArray items = read(getContext());
                JSArray list = new JSArray();
                for (int i = 0; i < items.length(); i++) {
                    JSONObject item = items.optJSONObject(i);
                    if (item == null) continue;
                    JSObject entry = new JSObject()
                        .put("id", item.optString("id"))
                        .put("title", item.optString("title"))
                        .put("body", item.optString("body"))
                        .put("at", item.optLong("at"));
                    JSONObject data = item.optJSONObject("data");
                    if (data != null) entry.put("data", data);
                    list.put(entry);
                }
                call.resolve(new JSObject().put("notifications", list));
            } catch (Exception error) {
                call.reject("Unable to list notifications", "FAILED");
            }
        });
    }

    /** 冷启动时把死亡进程里点开的通知补发给刚注册的监听器。 */
    private void deliverPendingTap() {
        SharedPreferences prefs = prefs(getContext());
        String raw = prefs.getString(KEY_PENDING_TAP, null);
        if (raw == null) return;
        prefs.edit().remove(KEY_PENDING_TAP).apply();
        try {
            notifyListeners("notification", new JSObject(raw), true);
        } catch (JSONException ignored) {
            // 损坏的待发送记录直接丢弃
        }
    }

    /** AlarmManager 到点：显示通知并从待发列表移除。 */
    static void fire(Context context, String id) {
        NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager == null) return;
        JSONObject item;
        synchronized (LOCK) {
            try {
                JSONArray items = read(context);
                item = find(items, id);
                if (item == null) return;
                JSONArray kept = new JSONArray();
                for (int i = 0; i < items.length(); i++) {
                    JSONObject entry = items.optJSONObject(i);
                    if (entry == null || !id.equals(entry.optString("id"))) kept.put(entry);
                }
                write(context, kept);
            } catch (Exception error) {
                return;
            }
        }
        ensureChannel(context);
        Intent tap = new Intent(context, LocalNotificationsReceiver.class)
            .setAction(ACTION_TAP)
            .setData(Uri.parse("appshell-local-notification://" + id))
            .putExtra(EXTRA_ID, id);
        PendingIntent contentIntent = PendingIntent.getBroadcast(context, id.hashCode(), tap, pendingFlags());
        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            ? new Notification.Builder(context, CHANNEL_ID)
            : new Notification.Builder(context);
        builder.setSmallIcon(context.getApplicationInfo().icon)
            .setContentTitle(item.optString("title"))
            .setContentText(item.optString("body"))
            .setAutoCancel(true)
            .setContentIntent(contentIntent);
        try {
            manager.notify(id.hashCode(), builder.build());
        } catch (SecurityException ignored) {
            // 通知权限被用户在设置里关闭：静默失败，状态由 request() / 系统设置反映。
        }
    }

    /** 用户点开通知：补发事件（App 存活时立即发，否则留给下次 load），并把 App 带到前台。 */
    static void tap(Context context, String id) {
        JSONObject item;
        synchronized (LOCK) {
            item = find(read(context), id);
        }
        JSObject payload = new JSObject().put("id", id);
        if (item != null && item.optJSONObject("data") != null) payload.put("data", item.optJSONObject("data"));
        LocalNotificationsPlugin plugin = current;
        if (plugin != null) {
            plugin.getBridge().executeOnMainThread(() -> plugin.notifyListeners("notification", payload, true));
        } else {
            prefs(context).edit().putString(KEY_PENDING_TAP, payload.toString()).apply();
        }
        try {
            context.startActivity(new Intent(context, MainActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP));
        } catch (Exception ignored) {
            // 启动前台失败不影响事件本身
        }
    }

    static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    static JSONArray read(Context context) {
        String raw = prefs(context).getString(KEY_ITEMS, "[]");
        try {
            return new JSONArray(raw == null ? "[]" : raw);
        } catch (JSONException error) {
            return new JSONArray();
        }
    }

    static void write(Context context, JSONArray items) {
        prefs(context).edit().putString(KEY_ITEMS, items.toString()).apply();
    }

    static JSONObject find(JSONArray items, String id) {
        for (int i = 0; i < items.length(); i++) {
            JSONObject item = items.optJSONObject(i);
            if (item != null && id.equals(item.optString("id"))) return item;
        }
        return null;
    }

    static void scheduleAlarm(Context context, String id, long at) {
        AlarmManager alarms = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (alarms == null) return;
        PendingIntent pending = PendingIntent.getBroadcast(context, id.hashCode(), fireIntent(context, id), pendingFlags());
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && !alarms.canScheduleExactAlarms()) {
            alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pending);
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            alarms.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pending);
        } else {
            alarms.setExact(AlarmManager.RTC_WAKEUP, at, pending);
        }
    }

    static void cancelAlarm(Context context, String id) {
        AlarmManager alarms = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (alarms == null) return;
        alarms.cancel(PendingIntent.getBroadcast(context, id.hashCode(), fireIntent(context, id), pendingFlags()));
    }

    private static Intent fireIntent(Context context, String id) {
        return new Intent(context, LocalNotificationsReceiver.class)
            .setAction(ACTION_FIRE)
            .setData(Uri.parse("appshell-local-notification://" + id))
            .putExtra(EXTRA_ID, id);
    }

    static int pendingFlags() {
        return PendingIntent.FLAG_UPDATE_CURRENT
            | (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0);
    }

    static void ensureChannel(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager == null) return;
        NotificationChannel channel = new NotificationChannel(CHANNEL_ID, AppShellConfig.APP_NAME,
            NotificationManager.IMPORTANCE_DEFAULT);
        manager.createNotificationChannel(channel);
    }

    /** 打开系统通知设置；保留给未来 Web API，不在共享契约中。 */
    @PluginMethod
    public void openSettings(PluginCall call) {
        Intent intent = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
            .putExtra(Settings.EXTRA_APP_PACKAGE, getContext().getPackageName())
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(intent);
        call.resolve();
    }
}
