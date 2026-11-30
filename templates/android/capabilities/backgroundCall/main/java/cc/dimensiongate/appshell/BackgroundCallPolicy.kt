package cc.dimensiongate.appshell

internal object BackgroundCallPolicy {
    fun status(granted: Boolean, denials: Int) = if (granted) "granted" else if (denials >= 2) "denied" else "prompt"
    fun returned(granted: Boolean, denials: Int) = if (granted) 0 else (denials.coerceIn(0, 2) + 1).coerceAtMost(2)
    fun microphoneForeground(granted: Boolean, background: Boolean, alreadyActive: Boolean) = granted && (!background || alreadyActive)
    fun canAcceptState(stopping: Boolean, ready: Boolean, failure: String?) = !stopping && ready && failure == null
}
