import Capacitor
import CoreLocation

/// 定位（与 Android 的 Geolocation 同名同语义），用 CLLocationManager。
/// getCurrent({ timeoutMs?, highAccuracy? }) / watch() / clearWatch({ id })，事件 position = 位置对象 + id。
/// NSLocationWhenInUseUsageDescription 由 permissions 里的 location 生成。
@objc(GeolocationPlugin)
final class GeolocationPlugin: CAPPlugin, CAPBridgedPlugin, CLLocationManagerDelegate {
    let identifier = "GeolocationPlugin"
    let jsName = "Geolocation"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "getCurrent", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "watch", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clearWatch", returnType: CAPPluginReturnPromise),
    ]

    private let manager = CLLocationManager()
    private var pending: CAPPluginCall?
    private var timeout: DispatchWorkItem?
    private var watches: [String] = []

    override func load() {
        self.manager.delegate = self
        self.manager.desiredAccuracy = kCLLocationAccuracyBest
    }

    @objc func getCurrent(_ call: CAPPluginCall) {
        guard self.pending == nil else {
            call.reject("a location request is already in progress", "FAILED")
            return
        }
        let timeoutMs = call.getInt("timeoutMs") ?? 10000
        guard (1000...60000).contains(timeoutMs) else {
            call.reject("timeoutMs must be between 1000 and 60000", "INVALID_ARGUMENT")
            return
        }
        let highAccuracy = call.getBool("highAccuracy") ?? true
        DispatchQueue.main.async {
            let status = self.manager.authorizationStatus
            guard status != .denied, status != .restricted else {
                call.reject("location permission denied", "PERMISSION_DENIED")
                return
            }
            self.pending = call
            self.manager.desiredAccuracy = highAccuracy ? kCLLocationAccuracyBest : kCLLocationAccuracyHundredMeters
            let work = DispatchWorkItem { [weak self] in
                guard let self, let pending = self.pending else { return }
                self.pending = nil
                self.timeout = nil
                pending.reject("location timed out", "FAILED")
            }
            self.timeout = work
            DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(timeoutMs), execute: work)
            self.manager.requestLocation()
        }
    }

    @objc func watch(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let status = self.manager.authorizationStatus
            guard status != .denied, status != .restricted else {
                call.reject("location permission denied", "PERMISSION_DENIED")
                return
            }
            if status == .notDetermined { self.manager.requestWhenInUseAuthorization() }
            let id = UUID().uuidString
            self.watches.append(id)
            self.manager.startUpdatingLocation()
            call.resolve(["id": id])
        }
    }

    @objc func clearWatch(_ call: CAPPluginCall) {
        guard let id = call.getString("id"), !id.isEmpty else {
            call.reject("id is required", "INVALID_ARGUMENT")
            return
        }
        DispatchQueue.main.async {
            self.watches.removeAll { $0 == id }
            if self.watches.isEmpty { self.manager.stopUpdatingLocation() }
            call.resolve(["ok": true])
        }
    }

    private func payload(_ location: CLLocation) -> [String: Any] {
        var data: [String: Any] = [
            "latitude": location.coordinate.latitude,
            "longitude": location.coordinate.longitude,
            "accuracy": location.horizontalAccuracy,
            "timestamp": location.timestamp.timeIntervalSince1970 * 1000,
        ]
        if location.verticalAccuracy >= 0 {
            data["altitude"] = location.altitude
        } else {
            data["altitude"] = NSNull()
        }
        return data
    }

    private enum LocationOutcome {
        case success([String: Any])
        case failure(String)
    }

    private func settle(_ call: CAPPluginCall, _ outcome: LocationOutcome) {
        self.timeout?.cancel()
        self.timeout = nil
        self.pending = nil
        switch outcome {
        case .success(let data):
            call.resolve(data)
        case .failure(let message):
            call.reject(message, "FAILED")
        }
    }

    // MARK: - CLLocationManagerDelegate

    func locationManager(_: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard let location = locations.last else { return }
        if let call = self.pending {
            self.settle(call, .success(self.payload(location)))
        }
        guard !self.watches.isEmpty, self.hasListeners("position") else { return }
        for id in self.watches {
            var data = self.payload(location)
            data["id"] = id
            self.notifyListeners("position", data: data)
        }
    }

    func locationManager(_: CLLocationManager, didFailWithError error: Error) {
        guard let call = self.pending else { return }
        if let clError = error as? CLError, clError.code == .denied {
            self.timeout?.cancel()
            self.timeout = nil
            self.pending = nil
            call.reject("location permission denied", "PERMISSION_DENIED")
            return
        }
        self.settle(call, .failure("location request failed"))
    }
}
