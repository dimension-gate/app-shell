package cc.dimensiongate.appshell;

import com.getcapacitor.PluginCall;

/**
 * Web → 原生的数值参数统一按 Number 读取。
 * Capacitor 的 getLong / getDouble 只认特定 Java 类型（Integer 与 Long 不互认），
 * 而同一个小整数在 JSON 里可能是 Integer、大整数是 Long，直接用会漏掉一半情况。
 */
final class PluginArgs {
    private PluginArgs() {}

    static Long longValue(PluginCall call, String name) {
        Object value = call.getData().opt(name);
        return value instanceof Number ? ((Number) value).longValue() : null;
    }

    static Double doubleValue(PluginCall call, String name) {
        Object value = call.getData().opt(name);
        return value instanceof Number ? ((Number) value).doubleValue() : null;
    }

    static Integer intValue(PluginCall call, String name) {
        Object value = call.getData().opt(name);
        return value instanceof Number ? ((Number) value).intValue() : null;
    }

    static boolean booleanValue(PluginCall call, String name, boolean fallback) {
        Object value = call.getData().opt(name);
        return value instanceof Boolean ? (Boolean) value : fallback;
    }
}
