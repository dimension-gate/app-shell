import Foundation

/// Audio hardware is separate from recovery intent; all calls run on the recorder's serial queue.
protocol NativeRecordingEngine: AnyObject {
    var isCapturing: Bool { get }
    var capturedFrames: Int64 { get }
    func pauseEngine()
    func markInterrupted()
    func rebuildEngine() throws
}

/// iOS owns interruption / route / suspension recovery, even when WKWebView is suspended.
/// Only an explicit resume may leave a user pause or a terminal failure.
final class NativeRecorderRecovery {
    private enum Phase { case recording, paused, interrupted, blocked }
    private var phase = Phase.recording
    private let engine: NativeRecordingEngine
    private let activate: () throws -> Void
    private let emit: (String, String) -> Void
    private let now: () -> TimeInterval
    private var progressAt: TimeInterval
    private var frames: Int64
    private var stallRestarts = 0
    private(set) var reason = "started"

    var state: String {
        switch self.phase {
        case .recording: "recording"
        case .paused, .interrupted: "paused"
        case .blocked: "interrupted"
        }
    }

    init(engine: NativeRecordingEngine, activate: @escaping () throws -> Void,
         now: @escaping () -> TimeInterval = { ProcessInfo.processInfo.systemUptime },
         emit: @escaping (String, String) -> Void)
    {
        self.engine = engine
        self.activate = activate
        self.now = now
        self.emit = emit
        self.progressAt = now()
        self.frames = engine.capturedFrames
    }

    func pause() {
        self.phase = .paused
        self.engine.pauseEngine()
        self.transition("requested")
    }

    func resume() throws {
        guard self.phase != .interrupted else {
            throw NSError(domain: "NativeRecorder", code: 7,
                          userInfo: [NSLocalizedDescriptionKey: "audio interruption is still active"])
        }
        self.phase = .recording
        self.stallRestarts = 0
        do { try self.restart("resumed") }
        catch { self.block("resume-failed"); throw error }
    }

    func interruptionBegan(wasSuspended: Bool) {
        guard self.phase == .recording else { return }
        if wasSuspended {
            // A delayed suspension notification is not a new phone call. No .ended is guaranteed.
            if !self.engine.isCapturing { self.recover("suspension-ended") }
            return
        }
        self.phase = .interrupted
        self.engine.markInterrupted()
        // Existing Web clients treat `interrupted` as terminal and send pause(). Do not cancel
        // native auto-resume while the OS still owns the microphone. No new bridge state needed.
        self.transition("system")
    }

    func interruptionEnded(shouldResume: Bool) {
        guard self.phase == .interrupted else { return }
        guard shouldResume else { self.block("resume-not-allowed"); return }
        self.phase = .recording
        self.recover("interruption-ended")
    }

    func recover(_ reason: String) {
        guard self.phase == .recording else { return }
        do { try self.restart(reason) }
        catch { self.block(reason + "-failed") }
    }

    /// Detect missing callbacks, not silent samples. A quiet room must never trigger a restart.
    /// The native timer keeps working without JS; foreground also checks after OS suspension.
    func checkCapture() {
        guard self.phase == .recording else { return }
        let frames = self.engine.capturedFrames
        if frames != self.frames {
            self.frames = frames
            self.progressAt = self.now()
            self.stallRestarts = 0
        }
        guard !self.engine.isCapturing || self.now() - self.progressAt >= 3 else { return }
        guard self.stallRestarts < 2 else { self.block("capture-stalled"); return }
        self.stallRestarts += 1
        self.recover("capture-restarted")
    }

    /// Re-emit the current outcome when the page returns, including failures missed in background.
    func foreground() {
        self.checkCapture()
        self.emit(self.state, self.reason)
    }

    private func restart(_ reason: String) throws {
        try self.activate()
        // Never trust a cached isRunning flag after iOS stops or reconfigures the audio unit.
        try self.engine.rebuildEngine()
        self.frames = self.engine.capturedFrames
        self.progressAt = self.now()
        self.transition(reason)
    }

    private func block(_ reason: String) {
        self.phase = .blocked
        self.engine.markInterrupted()
        self.transition(reason)
    }

    private func transition(_ reason: String) {
        self.reason = reason
        self.emit(self.state, reason)
    }
}
