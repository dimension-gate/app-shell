package cc.dimensiongate.appshell;

import android.Manifest;
import android.content.Context;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Build;
import android.os.CancellationSignal;
import android.os.Handler;
import android.os.Looper;

import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import org.json.JSONObject;

import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;

/** 定位（Android / 鸿蒙）。用系统 LocationManager，不依赖 Google Play Services。 */
@CapacitorPlugin(
    name = "Geolocation",
    permissions = { @Permission(alias = "location", strings = {
        Manifest.permission.ACCESS_COARSE_LOCATION, Manifest.permission.ACCESS_FINE_LOCATION }) }
)
public class GeolocationPlugin extends Plugin {
    private static final int MAX_WATCHES = 8;
    private final Map<String, Watch> watches = new HashMap<>();

    @Override
    protected void handleOnDestroy() {
        LocationManager manager = manager();
        if (manager != null) {
            for (Watch watch : watches.values()) {
                try {
                    manager.removeUpdates(watch.listener);
                } catch (Exception ignored) {
                    // 权限被撤销
                }
            }
        }
        watches.clear();
    }

    @PluginMethod
    public void getCurrent(PluginCall call) {
        Integer timeoutArg = PluginArgs.intValue(call, "timeoutMs");
        int timeout = timeoutArg == null ? 10000 : timeoutArg;
        if (timeout < 1000 || timeout > 60000) {
            call.reject("timeoutMs must be between 1000 and 60000", "INVALID_ARGUMENT");
            return;
        }
        if (getPermissionState("location") != PermissionState.GRANTED) {
            requestPermissionForAlias("location", call, "locationPermission");
            return;
        }
        startCurrent(call, timeout, PluginArgs.booleanValue(call, "highAccuracy", true));
    }

    @PermissionCallback
    private void locationPermission(PluginCall call) {
        if (getPermissionState("location") == PermissionState.GRANTED) getCurrent(call);
        else call.reject("Location permission is required", "PERMISSION_DENIED");
    }

    private void startCurrent(PluginCall call, int timeout, boolean highAccuracy) {
        LocationManager manager = manager();
        if (manager == null) {
            call.reject("Location is unavailable", "UNSUPPORTED");
            return;
        }
        final String provider = provider(manager, highAccuracy);
        if (provider == null) {
            call.reject("Location services are disabled", "FAILED");
            return;
        }
        call.setKeepAlive(true);
        final AtomicBoolean settled = new AtomicBoolean(false);
        final Handler handler = new Handler(Looper.getMainLooper());
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                final CancellationSignal signal = new CancellationSignal();
                handler.postDelayed(() -> {
                    if (!settled.compareAndSet(false, true)) return;
                    signal.cancel();
                    call.reject("Location timed out", "FAILED");
                }, timeout);
                manager.getCurrentLocation(provider, signal, ContextCompat.getMainExecutor(getContext()), location -> {
                    handler.removeCallbacksAndMessages(null);
                    if (location == null) {
                        if (settled.compareAndSet(false, true)) call.reject("Unable to determine location", "FAILED");
                    } else if (settled.compareAndSet(false, true)) {
                        call.resolve(position(location));
                    }
                });
            } else {
                final LocationListener listener = new LocationListener() {
                    @Override
                    public void onLocationChanged(Location location) {
                        handler.removeCallbacksAndMessages(null);
                        if (settled.compareAndSet(false, true)) call.resolve(position(location));
                        try {
                            manager.removeUpdates(this);
                        } catch (Exception ignored) {
                            // 已经移除
                        }
                    }
                };
                handler.postDelayed(() -> {
                    if (!settled.compareAndSet(false, true)) return;
                    try {
                        manager.removeUpdates(listener);
                    } catch (Exception ignored) {
                        // 已经移除
                    }
                    call.reject("Location timed out", "FAILED");
                }, timeout);
                manager.requestSingleUpdate(provider, listener, Looper.getMainLooper());
            }
        } catch (SecurityException error) {
            call.reject("Location permission is required", "PERMISSION_DENIED");
        } catch (Exception error) {
            call.reject("Unable to determine location", "FAILED");
        }
    }

    @PluginMethod
    public void watch(PluginCall call) {
        if (getPermissionState("location") != PermissionState.GRANTED) {
            requestPermissionForAlias("location", call, "watchPermission");
            return;
        }
        startWatch(call);
    }

    @PermissionCallback
    private void watchPermission(PluginCall call) {
        if (getPermissionState("location") == PermissionState.GRANTED) startWatch(call);
        else call.reject("Location permission is required", "PERMISSION_DENIED");
    }

    private void startWatch(PluginCall call) {
        LocationManager manager = manager();
        if (manager == null) {
            call.reject("Location is unavailable", "UNSUPPORTED");
            return;
        }
        synchronized (watches) {
            if (watches.size() >= MAX_WATCHES) {
                call.reject("at most " + MAX_WATCHES + " location watches", "INVALID_ARGUMENT");
                return;
            }
        }
        String provider = provider(manager, true);
        if (provider == null) {
            provider = provider(manager, false);
        }
        if (provider == null) {
            call.reject("Location services are disabled", "FAILED");
            return;
        }
        final String id = UUID.randomUUID().toString();
        final String chosen = provider;
        LocationListener listener = new LocationListener() {
            @Override
            public void onLocationChanged(Location location) {
                JSObject payload = position(location);
                payload.put("id", id);
                notifyListeners("position", payload);
            }
        };
        try {
            manager.requestLocationUpdates(chosen, 1000L, 0f, listener, Looper.getMainLooper());
            synchronized (watches) {
                watches.put(id, new Watch(chosen, listener));
            }
            call.resolve(new JSObject().put("id", id));
        } catch (SecurityException error) {
            call.reject("Location permission is required", "PERMISSION_DENIED");
        } catch (Exception error) {
            call.reject("Unable to start location updates", "FAILED");
        }
    }

    @PluginMethod
    public void clearWatch(PluginCall call) {
        String id = call.getString("id");
        if (id == null || id.isEmpty()) {
            call.reject("id is required", "INVALID_ARGUMENT");
            return;
        }
        Watch watch;
        synchronized (watches) {
            watch = watches.remove(id);
        }
        if (watch != null) {
            LocationManager manager = manager();
            if (manager != null) {
                try {
                    manager.removeUpdates(watch.listener);
                } catch (Exception ignored) {
                    // 权限被撤销
                }
            }
        }
        call.resolve(new JSObject().put("ok", true));
    }

    private LocationManager manager() {
        return (LocationManager) getContext().getSystemService(Context.LOCATION_SERVICE);
    }

    private static String provider(LocationManager manager, boolean highAccuracy) {
        String first = highAccuracy ? LocationManager.GPS_PROVIDER : LocationManager.NETWORK_PROVIDER;
        String second = highAccuracy ? LocationManager.NETWORK_PROVIDER : LocationManager.GPS_PROVIDER;
        if (manager.isProviderEnabled(first)) return first;
        if (manager.isProviderEnabled(second)) return second;
        return null;
    }

    private static JSObject position(Location location) {
        return new JSObject()
            .put("latitude", location.getLatitude())
            .put("longitude", location.getLongitude())
            .put("accuracy", (double) location.getAccuracy())
            .put("altitude", location.hasAltitude() ? (Object) location.getAltitude() : JSONObject.NULL)
            .put("timestamp", location.getTime());
    }

    private static final class Watch {
        final String provider;
        final LocationListener listener;

        Watch(String provider, LocationListener listener) {
            this.provider = provider;
            this.listener = listener;
        }
    }
}
