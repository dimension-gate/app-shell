package cc.dimensiongate.appshell;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** 本地通知的到点 / 点开广播；清单里的 receiver 由 localNotifications 能力片段登记。 */
public class LocalNotificationsReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null) return;
        String id = intent.getStringExtra(LocalNotificationsPlugin.EXTRA_ID);
        if (id == null) return;
        if (LocalNotificationsPlugin.ACTION_TAP.equals(intent.getAction())) {
            LocalNotificationsPlugin.tap(context, id);
        } else {
            LocalNotificationsPlugin.fire(context, id);
        }
    }
}
