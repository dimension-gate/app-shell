import Foundation

private final class AudioDriver: NativeRecordingEngine {
    var isCapturing = true
    var capturedFrames: Int64 = 0
    var restarts = 0
    var pauses = 0
    var interruptions = 0
    var fails = false
    func pauseEngine() { self.pauses += 1; self.isCapturing = false }
    func markInterrupted() { self.interruptions += 1; self.isCapturing = false }
    func rebuildEngine() throws {
        self.restarts += 1
        if self.fails { throw NSError(domain: "test", code: 1) }
        self.isCapturing = true
    }
}

private final class Fixture {
    let audio = AudioDriver()
    var time: TimeInterval = 0
    var activations = 0
    var webPauses = 0
    var events: [String] = []
    lazy var recorder = NativeRecorderRecovery(engine: self.audio, activate: { self.activations += 1 }, now: { self.time }) { state, reason in
        self.events.append(state + ":" + reason)
        // Existing Web adapter pauses NativeRecorder only for terminal `interrupted` events.
        if state == "interrupted" { self.webPauses += 1 }
    }
    init() { _ = self.recorder }
}

@main
private enum RecoveryTests {
    static func main() throws {
        let f = Fixture()
        f.recorder.interruptionBegan(wasSuspended: true)
        precondition(f.audio.isCapturing && f.audio.interruptions == 0 && f.events.isEmpty)
        print("PASS: delayed suspension leaves working capture untouched")

        let suspended = Fixture()
        suspended.audio.isCapturing = false
        suspended.recorder.interruptionBegan(wasSuspended: true)
        precondition(suspended.audio.restarts == 1 && suspended.recorder.state == "recording")
        print("PASS: suspended engine recovers without waiting for an ended notification")

        let paused = Fixture()
        paused.recorder.pause()
        paused.recorder.interruptionBegan(wasSuspended: false)
        paused.recorder.interruptionEnded(shouldResume: true)
        paused.recorder.recover("media-services-reset")
        paused.recorder.recover("route-changed")
        paused.time = 100
        paused.recorder.foreground()
        precondition(paused.audio.restarts == 0 && paused.recorder.state == "paused")
        print("PASS: pause survives interruptions, media reset, route changes and foreground")
        try paused.recorder.resume()
        precondition(paused.audio.restarts == 1 && paused.recorder.state == "recording")
        print("PASS: explicit resume rebuilds a paused engine")

        let call = Fixture()
        call.recorder.interruptionBegan(wasSuspended: false)
        call.recorder.interruptionBegan(wasSuspended: false)
        call.time = 50
        call.recorder.checkCapture()
        call.recorder.recover("media-services-reset")
        call.recorder.foreground()
        precondition(call.audio.interruptions == 1 && call.audio.restarts == 0 && call.webPauses == 0)
        do { try call.recorder.resume(); preconditionFailure("must not steal audio during a call") }
        catch { precondition(call.audio.restarts == 0) }
        call.recorder.interruptionEnded(shouldResume: true)
        precondition(call.audio.restarts == 1 && call.recorder.state == "recording" && call.webPauses == 0)
        print("PASS: a real interruption waits for OS permission then resumes without a Web pause")

        let manual = Fixture()
        manual.recorder.interruptionBegan(wasSuspended: false)
        manual.recorder.pause()
        manual.recorder.interruptionEnded(shouldResume: true)
        precondition(manual.audio.restarts == 0 && manual.recorder.state == "paused")
        print("PASS: user pause during a call cancels auto-resume")

        let denied = Fixture()
        denied.recorder.interruptionBegan(wasSuspended: false)
        denied.recorder.interruptionEnded(shouldResume: false)
        denied.time = 100
        denied.recorder.foreground()
        denied.recorder.recover("route-changed")
        precondition(denied.recorder.state == "interrupted" && denied.audio.restarts == 0)
        precondition(denied.events.last == "interrupted:resume-not-allowed")
        print("PASS: denied auto-resume stays terminal and is replayed on foreground")

        let quiet = Fixture()
        for second in 1 ... 10 {
            quiet.time = Double(second)
            quiet.audio.capturedFrames += 16000 // Samples can all be zero; only progress matters.
            quiet.recorder.checkCapture()
        }
        precondition(quiet.audio.restarts == 0)
        print("PASS: silent samples are valid capture progress")

        let stalled = Fixture()
        stalled.time = 3
        stalled.recorder.checkCapture()
        stalled.time = 6
        stalled.recorder.checkCapture()
        stalled.time = 9
        stalled.recorder.checkCapture()
        stalled.time = 12
        stalled.recorder.checkCapture()
        precondition(stalled.audio.restarts == 2 && stalled.recorder.state == "interrupted")
        precondition(stalled.events.last == "interrupted:capture-stalled")
        print("PASS: callback stall has bounded native recovery, then an explicit failure")

        let stopped = Fixture()
        stopped.audio.isCapturing = false
        stopped.recorder.foreground()
        precondition(stopped.audio.restarts == 1)
        stopped.audio.capturedFrames += 3200
        stopped.time = 1
        stopped.recorder.checkCapture()
        stopped.time = 4
        stopped.recorder.checkCapture()
        precondition(stopped.audio.restarts == 2 && stopped.recorder.state == "recording")
        print("PASS: stopped audio unit recovers immediately; real progress resets its retry budget")

        let failed = Fixture()
        failed.audio.fails = true
        failed.recorder.interruptionBegan(wasSuspended: false)
        failed.recorder.interruptionEnded(shouldResume: true)
        precondition(failed.recorder.state == "interrupted" && failed.webPauses == 1)
        failed.time = 100
        failed.recorder.checkCapture()
        precondition(failed.audio.restarts == 1)
        failed.audio.fails = false
        try failed.recorder.resume()
        precondition(failed.recorder.state == "recording" && failed.audio.restarts == 2)
        print("PASS: resume failure seals capture until explicit retry succeeds")
    }
}
