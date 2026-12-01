package cc.dimensiongate.appshell;

import android.media.AudioAttributes;
import android.media.MediaPlayer;
import android.net.Uri;
import android.support.v4.media.session.MediaSessionCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.HashMap;
import java.util.Iterator;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;

/**
 * 音频播放（iOS / 鸿蒙同名同语义）。Android 用 MediaPlayer + MediaSessionCompat。
 * 不做前台服务：App 被系统挂起后继续播放受系统限制，这一点在文档中注明。
 */
@CapacitorPlugin(name = "AudioPlayer")
public class AudioPlayerPlugin extends Plugin {
    private static final int MAX_INSTANCES = 4;
    private final Map<String, Instance> players = new HashMap<>();

    @Override
    protected void handleOnDestroy() {
        for (Instance instance : players.values()) instance.release();
        players.clear();
    }

    @PluginMethod
    public void load(PluginCall call) {
        String url = call.getString("url");
        if (!validUrl(url)) {
            call.reject("url must be an https URL", "INVALID_ARGUMENT");
            return;
        }
        synchronized (players) {
            if (players.size() >= MAX_INSTANCES) {
                call.reject("at most " + MAX_INSTANCES + " audio instances", "INVALID_ARGUMENT");
                return;
            }
        }
        Map<String, String> headers = headers(call.getObject("headers"));
        boolean autoplay = PluginArgs.booleanValue(call, "autoplay", false);
        boolean loop = PluginArgs.booleanValue(call, "loop", false);
        final String id = UUID.randomUUID().toString();
        getBridge().executeOnMainThread(() -> {
            MediaPlayer player = new MediaPlayer();
            Instance instance = new Instance(id, player);
            player.setAudioAttributes(new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_MEDIA)
                .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                .build());
            player.setLooping(loop);
            player.setOnPreparedListener(mediaPlayer -> {
                instance.state = autoplay ? "playing" : "idle";
                if (autoplay) mediaPlayer.start();
                emitStatus(instance);
            });
            player.setOnCompletionListener(mediaPlayer -> {
                instance.state = "ended";
                emitStatus(instance);
            });
            player.setOnErrorListener((mediaPlayer, what, extra) -> {
                instance.state = "error";
                instance.error = "MediaPlayer error " + what + "/" + extra;
                emitStatus(instance);
                return true;
            });
            try {
                if (headers.isEmpty()) player.setDataSource(url);
                else player.setDataSource(getContext(), Uri.parse(url), headers);
                MediaSessionCompat session = new MediaSessionCompat(getContext(), "AppShellAudio-" + id);
                session.setCallback(new MediaSessionCompat.Callback() {
                    @Override
                    public void onPlay() {
                        getBridge().executeOnMainThread(() -> {
                            if (instance.state.equals("ended")) player.seekTo(0);
                            player.start();
                            instance.state = "playing";
                            emitStatus(instance);
                        });
                    }

                    @Override
                    public void onPause() {
                        getBridge().executeOnMainThread(() -> {
                            if (player.isPlaying()) player.pause();
                            instance.state = "paused";
                            emitStatus(instance);
                        });
                    }

                    @Override
                    public void onStop() {
                        getBridge().executeOnMainThread(() -> {
                            instance.release();
                            synchronized (players) {
                                players.remove(id);
                            }
                        });
                    }
                });
                session.setActive(true);
                instance.session = session;
                synchronized (players) {
                    players.put(id, instance);
                }
                player.prepareAsync();
                call.resolve(new JSObject().put("id", id));
            } catch (Exception error) {
                instance.release();
                call.reject("Unable to load audio", "FAILED");
            }
        });
    }

    @PluginMethod
    public void play(PluginCall call) {
        withPlayer(call, instance -> {
            if (instance.state.equals("ended")) instance.player.seekTo(0);
            instance.player.start();
            instance.state = "playing";
            emitStatus(instance);
            call.resolve(new JSObject().put("ok", true));
        });
    }

    @PluginMethod
    public void pause(PluginCall call) {
        withPlayer(call, instance -> {
            if (instance.player.isPlaying()) instance.player.pause();
            instance.state = "paused";
            emitStatus(instance);
            call.resolve(new JSObject().put("ok", true));
        });
    }

    @PluginMethod
    public void seek(PluginCall call) {
        Long position = PluginArgs.longValue(call, "positionMs");
        if (position == null || position < 0) {
            call.reject("positionMs must be a non-negative number", "INVALID_ARGUMENT");
            return;
        }
        int target = (int) Math.min(position, Integer.MAX_VALUE);
        withPlayer(call, instance -> {
            instance.player.seekTo(target);
            call.resolve(new JSObject().put("ok", true));
        });
    }

    @PluginMethod
    public void stop(PluginCall call) {
        String id = call.getString("id");
        Instance instance;
        synchronized (players) {
            instance = id == null ? null : players.remove(id);
        }
        if (instance == null) {
            call.reject("unknown audio id", "INVALID_ARGUMENT");
            return;
        }
        getBridge().executeOnMainThread(() -> {
            instance.release();
            call.resolve(new JSObject().put("ok", true));
        });
    }

    @PluginMethod
    public void setVolume(PluginCall call) {
        Double volume = PluginArgs.doubleValue(call, "volume");
        if (volume == null || volume < 0 || volume > 1) {
            call.reject("volume must be between 0 and 1", "INVALID_ARGUMENT");
            return;
        }
        float level = volume.floatValue();
        withPlayer(call, instance -> {
            instance.player.setVolume(level, level);
            call.resolve(new JSObject().put("ok", true));
        });
    }

    @PluginMethod
    public void getStatus(PluginCall call) {
        String id = call.getString("id");
        Instance instance;
        synchronized (players) {
            instance = id == null ? null : players.get(id);
        }
        if (instance == null) {
            call.reject("unknown audio id", "INVALID_ARGUMENT");
            return;
        }
        getBridge().executeOnMainThread(() -> call.resolve(status(instance, false)));
    }

    private void withPlayer(PluginCall call, PlayerAction action) {
        String id = call.getString("id");
        Instance instance;
        synchronized (players) {
            instance = id == null ? null : players.get(id);
        }
        if (instance == null) {
            call.reject("unknown audio id", "INVALID_ARGUMENT");
            return;
        }
        getBridge().executeOnMainThread(() -> {
            try {
                action.run(instance);
            } catch (Exception error) {
                call.reject("Audio operation failed", "FAILED");
            }
        });
    }

    private void emitStatus(Instance instance) {
        if (getBridge() == null) return;
        notifyListeners("status", status(instance, true));
    }

    private static JSObject status(Instance instance, boolean withId) {
        JSObject result = new JSObject();
        if (withId) result.put("id", instance.id);
        result.put("state", instance.state);
        int position = 0;
        int duration = 0;
        try {
            position = instance.player.getCurrentPosition();
        } catch (IllegalStateException ignored) {
            // 未进入 prepared 之前无法取位置
        }
        try {
            duration = Math.max(instance.player.getDuration(), 0);
        } catch (IllegalStateException ignored) {
            // 同上
        }
        result.put("positionMs", position);
        result.put("durationMs", duration);
        if (instance.error != null) result.put("error", instance.error);
        return result;
    }

    private static boolean validUrl(String url) {
        if (url == null) return false;
        Uri uri;
        try {
            uri = Uri.parse(url);
        } catch (IllegalArgumentException error) {
            return false;
        }
        return uri.getScheme() != null && "https".equals(uri.getScheme().toLowerCase(Locale.ROOT))
            && uri.getHost() != null && uri.getUserInfo() == null;
    }

    private static Map<String, String> headers(JSObject object) {
        Map<String, String> headers = new HashMap<>();
        if (object == null) return headers;
        Iterator<String> keys = object.keys();
        while (keys.hasNext()) {
            String key = keys.next();
            String value = object.optString(key, null);
            if (value != null) headers.put(key, value);
        }
        return headers;
    }

    private interface PlayerAction {
        void run(Instance instance);
    }

    private static final class Instance {
        final String id;
        final MediaPlayer player;
        MediaSessionCompat session;
        String state = "loading";
        String error;

        Instance(String id, MediaPlayer player) {
            this.id = id;
            this.player = player;
        }

        void release() {
            try {
                player.reset();
                player.release();
            } catch (Exception ignored) {
                // 已经释放
            }
            if (session != null) {
                try {
                    session.setActive(false);
                    session.release();
                } catch (Exception ignored) {
                    // 已经释放
                }
            }
        }
    }
}
