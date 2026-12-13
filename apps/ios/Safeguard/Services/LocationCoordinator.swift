import CoreLocation
import Foundation
import UIKit

@MainActor
final class LocationCoordinator: NSObject, ObservableObject {
    @Published private(set) var authorizationStatus: CLAuthorizationStatus
    @Published private(set) var lastLocation: CLLocation?
    @Published private(set) var lastErrorMessage: String?
    @Published private(set) var isTracking = false
    @Published private(set) var isLowPowerMode = ProcessInfo.processInfo.isLowPowerModeEnabled
    @Published private(set) var queuedPointCount = 0

    private let manager = CLLocationManager()
    private let queue: OfflineLocationQueue
    private var activeSessionId: UUID?
    private var onLocationFix: ((LocationPointPayload) async -> Bool)?

    override init() {
        let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        let queueURL = appSupport.appendingPathComponent("safeguard_pending_locations.json")
        self.queue = OfflineLocationQueue(fileURL: queueURL, maxPoints: 200)
        self.authorizationStatus = manager.authorizationStatus
        self.queuedPointCount = queue.all().count
        super.init()

        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyBest
        manager.distanceFilter = 10
        manager.activityType = .otherNavigation

        NotificationCenter.default.addObserver(
            self,
            selector: #selector(powerStateChanged),
            name: .NSProcessInfoPowerStateDidChange,
            object: nil
        )
    }

    deinit {
        NotificationCenter.default.removeObserver(self)
    }

    var currentBatteryPercent: Int? {
        UIDevice.current.isBatteryMonitoringEnabled = true
        let level = UIDevice.current.batteryLevel
        return level >= 0 ? Int((level * 100).rounded()) : nil
    }

    var permissionSummary: String {
        switch authorizationStatus {
        case .authorizedAlways:
            return "Always (best-effort background updates allowed)"
        case .authorizedWhenInUse:
            return "While Using App (background updates may pause when locked)"
        case .denied:
            return "Denied in iOS Settings"
        case .restricted:
            return "Restricted by device policy"
        case .notDetermined:
            return "Not requested yet"
        @unknown default:
            return "Unknown"
        }
    }

    func requestAppropriateAuthorization(preferAlways: Bool) {
        if authorizationStatus == .notDetermined {
            manager.requestWhenInUseAuthorization()
        } else if preferAlways && authorizationStatus == .authorizedWhenInUse {
            manager.requestAlwaysAuthorization()
        }
    }

    func startTracking(
        sessionId: UUID,
        onFix: @escaping (LocationPointPayload) async -> Bool
    ) {
        activeSessionId = sessionId
        onLocationFix = onFix
        lastErrorMessage = nil

        guard authorizationStatus == .authorizedAlways || authorizationStatus == .authorizedWhenInUse else {
            isTracking = false
            requestAppropriateAuthorization(preferAlways: true)
            return
        }

        if authorizationStatus == .authorizedAlways {
            manager.allowsBackgroundLocationUpdates = true
            manager.showsBackgroundLocationIndicator = true
            manager.pausesLocationUpdatesAutomatically = false
        } else {
            manager.allowsBackgroundLocationUpdates = false
        }

        manager.startUpdatingLocation()
        isTracking = true
    }

    func stopTracking() {
        manager.stopUpdatingLocation()
        manager.allowsBackgroundLocationUpdates = false
        isTracking = false
        activeSessionId = nil
        onLocationFix = nil
    }

    func flushQueuedPoints(upload: ([LocationPointPayload]) async throws -> Void) async {
        let pending = queue.all()
        queuedPointCount = pending.count
        guard !pending.isEmpty else { return }

        do {
            try await upload(pending)
            queue.removeFirst(pending.count)
            queuedPointCount = queue.all().count
        } catch {
            lastErrorMessage = "Offline queue sync paused: \(error.localizedDescription)"
        }
    }

    @objc private func powerStateChanged() {
        Task { @MainActor in
            self.isLowPowerMode = ProcessInfo.processInfo.isLowPowerModeEnabled
        }
    }
}

extension LocationCoordinator: CLLocationManagerDelegate {
    nonisolated func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        let status = manager.authorizationStatus
        Task { @MainActor in
            self.authorizationStatus = status
            if let sid = self.activeSessionId, let handler = self.onLocationFix,
               (status == .authorizedAlways || status == .authorizedWhenInUse) {
                self.startTracking(sessionId: sid, onFix: handler)
            }
        }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard let latest = locations.last else { return }
        Task { @MainActor in
            self.lastLocation = latest
            self.lastErrorMessage = nil
            guard let sessionId = self.activeSessionId else { return }

            let payload = LocationPointPayload(
                sessionId: sessionId,
                latitude: latest.coordinate.latitude,
                longitude: latest.coordinate.longitude,
                accuracyM: latest.horizontalAccuracy >= 0 ? latest.horizontalAccuracy : nil,
                capturedAt: latest.timestamp
            )

            if let handler = self.onLocationFix {
                let uploaded = await handler(payload)
                if !uploaded {
                    self.queue.enqueue(payload)
                    self.queuedPointCount = self.queue.all().count
                }
            }
        }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        Task { @MainActor in
            self.lastErrorMessage = error.localizedDescription
        }
    }
}
