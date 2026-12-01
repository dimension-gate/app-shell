package cc.dimensiongate.appshell;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.os.Build;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** 网络状态（iOS / 桌面 / 鸿蒙同名同语义）。用 ConnectivityManager，不额外引依赖。 */
@CapacitorPlugin(name = "Network")
public class NetworkPlugin extends Plugin {
    private ConnectivityManager.NetworkCallback callback;

    @Override
    public void load() {
        register();
    }

    @Override
    protected void handleOnDestroy() {
        unregister();
    }

    @PluginMethod
    public void getStatus(PluginCall call) {
        call.resolve(status(getContext()));
    }

    private void register() {
        ConnectivityManager manager = manager();
        if (manager == null) return;
        callback = new ConnectivityManager.NetworkCallback() {
            @Override
            public void onAvailable(Network network) {
                emit();
            }

            @Override
            public void onLost(Network network) {
                emit();
            }

            @Override
            public void onCapabilitiesChanged(Network network, NetworkCapabilities capabilities) {
                emit();
            }
        };
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                manager.registerDefaultNetworkCallback(callback);
            } else {
                manager.registerNetworkCallback(new NetworkRequest.Builder().build(), callback);
            }
        } catch (Exception error) {
            callback = null;
        }
    }

    private void unregister() {
        ConnectivityManager manager = manager();
        if (manager == null || callback == null) return;
        try {
            manager.unregisterNetworkCallback(callback);
        } catch (Exception ignored) {
            // 已经注销或权限被撤销
        }
        callback = null;
    }

    private void emit() {
        JSObject current = status(getContext());
        if (getBridge() == null) return;
        getBridge().executeOnMainThread(() -> notifyListeners("change", current));
    }

    private ConnectivityManager manager() {
        return (ConnectivityManager) getContext().getSystemService(Context.CONNECTIVITY_SERVICE);
    }

    static JSObject status(Context context) {
        ConnectivityManager manager = (ConnectivityManager) context.getSystemService(Context.CONNECTIVITY_SERVICE);
        JSObject result = new JSObject();
        Network network = manager == null ? null : manager.getActiveNetwork();
        if (network == null) {
            result.put("connected", false);
            result.put("type", "none");
            result.put("metered", false);
            return result;
        }
        NetworkCapabilities capabilities = manager.getNetworkCapabilities(network);
        String type = "unknown";
        boolean metered = false;
        if (capabilities != null) {
            if (capabilities.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) type = "wifi";
            else if (capabilities.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)) type = "cellular";
            else if (capabilities.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)) type = "ethernet";
            metered = !capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED);
        }
        result.put("connected", true);
        result.put("type", type);
        result.put("metered", metered);
        return result;
    }
}
