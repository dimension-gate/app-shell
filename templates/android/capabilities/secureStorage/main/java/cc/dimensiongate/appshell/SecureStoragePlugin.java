package cc.dimensiongate.appshell;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.security.KeyStore;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * 安全存储（iOS / 桌面 / 鸿蒙同名同语义）。Android 用 AndroidKeyStore 里的 AES/GCM 密钥加密，
 * SharedPreferences 只存 iv 与密文，不落明文。
 */
@CapacitorPlugin(name = "SecureStorage")
public class SecureStoragePlugin extends Plugin {
    private static final String PREFS = "AppShellSecureStorage";
    private static final String KEYSTORE = "AndroidKeyStore";
    private static final String ALIAS = "appshell_secure_storage";
    private static final String TRANSFORMATION = "AES/GCM/NoPadding";
    private static final int TAG_BITS = 128;
    private static final Object KEY_LOCK = new Object();

    private final ExecutorService io = Executors.newSingleThreadExecutor();

    @Override
    protected void handleOnDestroy() {
        io.shutdownNow();
    }

    @PluginMethod
    public void get(PluginCall call) {
        String key = validKey(call);
        if (key == null) return;
        io.execute(() -> {
            try {
                String stored = prefs().getString(key, null);
                if (stored == null) {
                    call.resolve(new JSObject().put("value", org.json.JSONObject.NULL));
                    return;
                }
                call.resolve(new JSObject().put("value", decrypt(stored)));
            } catch (Exception error) {
                call.reject("Unable to read secure value", "FAILED");
            }
        });
    }

    @PluginMethod
    public void set(PluginCall call) {
        String key = validKey(call);
        if (key == null) return;
        String value = call.getString("value");
        if (value == null) {
            call.reject("value is required", "INVALID_ARGUMENT");
            return;
        }
        io.execute(() -> {
            try {
                prefs().edit().putString(key, encrypt(value)).apply();
                call.resolve(new JSObject().put("ok", true));
            } catch (Exception error) {
                call.reject("Unable to store secure value", "FAILED");
            }
        });
    }

    @PluginMethod
    public void remove(PluginCall call) {
        String key = validKey(call);
        if (key == null) return;
        io.execute(() -> {
            prefs().edit().remove(key).apply();
            call.resolve(new JSObject().put("ok", true));
        });
    }

    @PluginMethod
    public void clear(PluginCall call) {
        io.execute(() -> {
            prefs().edit().clear().apply();
            call.resolve(new JSObject().put("ok", true));
        });
    }

    private String validKey(PluginCall call) {
        String key = call.getString("key");
        if (key == null || key.isEmpty() || key.length() > 128) {
            call.reject("key must be 1-128 characters", "INVALID_ARGUMENT");
            return null;
        }
        return key;
    }

    private SharedPreferences prefs() {
        return getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private static SecretKey secretKey() throws Exception {
        synchronized (KEY_LOCK) {
            KeyStore store = KeyStore.getInstance(KEYSTORE);
            store.load(null);
            if (store.containsAlias(ALIAS)) return (SecretKey) store.getKey(ALIAS, null);
            KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE);
            generator.init(new KeyGenParameterSpec.Builder(ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build());
            return generator.generateKey();
        }
    }

    private static String encrypt(String value) throws Exception {
        Cipher cipher = Cipher.getInstance(TRANSFORMATION);
        // Keystore 自己生成随机 IV；向 GCM 显式传 IV 会被拒为 CALLER_NONCE_PROHIBITED。
        cipher.init(Cipher.ENCRYPT_MODE, secretKey());
        byte[] iv = cipher.getIV();
        byte[] encrypted = cipher.doFinal(value.getBytes("UTF-8"));
        return Base64.encodeToString(iv, Base64.NO_WRAP) + ":" + Base64.encodeToString(encrypted, Base64.NO_WRAP);
    }

    private static String decrypt(String stored) throws Exception {
        int separator = stored.indexOf(':');
        if (separator <= 0) throw new IllegalArgumentException("malformed value");
        byte[] iv = Base64.decode(stored.substring(0, separator), Base64.NO_WRAP);
        byte[] encrypted = Base64.decode(stored.substring(separator + 1), Base64.NO_WRAP);
        Cipher cipher = Cipher.getInstance(TRANSFORMATION);
        cipher.init(Cipher.DECRYPT_MODE, secretKey(), new GCMParameterSpec(TAG_BITS, iv));
        return new String(cipher.doFinal(encrypted), "UTF-8");
    }
}
