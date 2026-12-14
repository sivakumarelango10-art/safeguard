import Foundation
import Network
import Supabase
import SwiftUI

@MainActor
final class AppState: ObservableObject {
    @Published var isAuthenticated = false
    @Published var userId: UUID?
    @Published var userEmail: String = ""
    @Published var profile: UserProfile?
    @Published var contacts: [TrustedContact] = []
    @Published var sessions: [EmergencySession] = []
    @Published var notificationLogs: [NotificationLog] = []
    @Published var evidenceFiles: [EvidenceFile] = []
    @Published var outgoingInvitations: [GuardianInvitation] = []
    @Published var outgoingGrants: [GuardianGrant] = []
    @Published var incomingInvitations: [PendingIncomingInvitation] = []
    @Published var sharedData: [GuardianSharedGrantData] = []
    @Published var pendingInviteToken: String?

    @Published var isOnline = true
    @Published var isBusy = false
    @Published var statusMessage: String?
    @Published var errorMessage: String?
    @Published var configError: String?

    let locationCoordinator = LocationCoordinator()
    let recorderService = EvidenceRecorderService()
    let notificationManager = NotificationManager()

    private var supabase: SupabaseService?
    private let pathMonitor = NWPathMonitor()
    private var authTask: Task<Void, Never>?

    var activeSession: EmergencySession? {
        sessions.first { $0.status == .active }
    }

    init() {
        do {
            self.supabase = try SupabaseService()
        } catch {
            self.configError = error.localizedDescription
        }

        pathMonitor.pathUpdateHandler = { [weak self] path in
            let online = path.status == .satisfied
            Task { @MainActor [weak self] in
                guard let self else { return }
                let wasOffline = !self.isOnline
                self.isOnline = online
                if online && wasOffline {
                    await self.flushOfflineLocations()
                }
            }
        }
        pathMonitor.start(queue: DispatchQueue(label: "com.safeguard.network-monitor"))
    }

    deinit {
        pathMonitor.cancel()
        authTask?.cancel()
    }

    func start() async {
        guard let supabase else { return }
        await notificationManager.refreshStatus()

        if let session = try? await supabase.client.auth.session {
            applySession(session)
            await refreshAll()
        }

        authTask?.cancel()
        authTask = Task { [weak self] in
            for await (_, session) in supabase.client.auth.authStateChanges {
                guard let self else { return }
                await MainActor.run {
                    self.applySession(session)
                }
                if session != nil {
                    await self.refreshAll()
                }
            }
        }
    }

    func handleIncomingURL(_ url: URL) async {
        if let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
           let invite = components.queryItems?.first(where: { $0.name == "invite" })?.value {
            pendingInviteToken = invite
        }
        guard let supabase else { return }
        do {
            try await supabase.handleIncomingURL(url)
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func sendMagicLink(email: String) async {
        guard let supabase else { return }
        isBusy = true
        errorMessage = nil
        statusMessage = nil
        defer { isBusy = false }

        do {
            try await supabase.sendMagicLink(email: email, inviteToken: pendingInviteToken)
            statusMessage = "Check your email for the secure SAFEGUARD sign-in link."
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func signOut() async {
        guard let supabase else { return }
        locationCoordinator.stopTracking()
        try? await supabase.signOut()
        applySession(nil)
    }

    func refreshAll() async {
        guard let supabase, let uid = userId else { return }
        do {
            async let prof = supabase.fetchProfile(userId: uid)
            async let cts = supabase.fetchContacts(userId: uid)
            async let sess = supabase.fetchSessions(userId: uid)
            async let ev = supabase.fetchEvidenceFiles(ownerId: uid)
            async let outInv = supabase.fetchOutgoingInvitations(ownerId: uid)
            async let outGrants = supabase.fetchOutgoingGrants(ownerId: uid)
            async let inInv = supabase.fetchPendingIncomingInvitations()
            async let shared = supabase.fetchGuardianSharedData()

            self.profile = try await prof
            self.contacts = try await cts
            self.sessions = try await sess
            self.evidenceFiles = try await ev
            self.outgoingInvitations = try await outInv
            self.outgoingGrants = try await outGrants
            self.incomingInvitations = try await inInv
            self.sharedData = try await shared

            if let active = self.activeSession {
                self.notificationLogs = try await supabase.fetchNotificationLogs(sessionId: active.id)
            } else {
                self.notificationLogs = []
            }
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func activateSOS(isTestMode: Bool) async {
        guard let supabase, let uid = userId, activeSession == nil else { return }
        isBusy = true
        errorMessage = nil
        statusMessage = nil
        defer { isBusy = false }

        locationCoordinator.requestAppropriateAuthorization(preferAlways: true)
        let loc = locationCoordinator.lastLocation
        let locStatus: SessionLocationStatus
        if locationCoordinator.authorizationStatus == .denied || locationCoordinator.authorizationStatus == .restricted {
            locStatus = .permissionDenied
        } else if loc != nil {
            locStatus = .tracking
        } else {
            locStatus = .pending
        }

        do {
            let created = try await supabase.createEmergencySession(
                ownerId: uid,
                isTestMode: false,
                locationStatus: locStatus,
                latitude: loc?.coordinate.latitude,
                longitude: loc?.coordinate.longitude,
                accuracyM: loc?.horizontalAccuracy,
                batteryPercent: locationCoordinator.currentBatteryPercent
            )

            locationCoordinator.startTracking(sessionId: created.id) { [weak self] payload in
                guard let self, let supabase = self.supabase, let uid = self.userId, self.isOnline else {
                    return false
                }
                do {
                    try await supabase.uploadLocationBatch(points: [payload], ownerId: uid)
                    return true
                } catch {
                    return false
                }
            }

            do {
                let dispatch = try await supabase.dispatchNotifications(sessionId: created.id, isTestMode: false)
                statusMessage = dispatch.simulated == true
                    ? "Simulated alert logged without messaging contacts."
                    : "Emergency session active. Meta API accepted \(dispatch.acceptedByProvider ?? 0)/\(dispatch.requested ?? 0) requests (acceptance is not delivery confirmation)."
            } catch {
                // SOS session and GPS tracking MUST remain active even when WhatsApp dispatch is unavailable/disabled.
                statusMessage = "Emergency session active. WhatsApp alerts are currently unavailable — call \(AppConfig.emergencyNumber) or contact trusted people directly."
                errorMessage = "WhatsApp alert skipped or unavailable: \(error.localizedDescription)"
            }
            await refreshAll()
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func closeSOS(status: EmergencySessionStatus, note: String) async {
        guard let supabase, let uid = userId, let active = activeSession else { return }
        isBusy = true
        errorMessage = nil
        defer { isBusy = false }

        locationCoordinator.stopTracking()
        do {
            try await supabase.closeSession(
                sessionId: active.id,
                ownerId: uid,
                status: status,
                note: note.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : note
            )
            statusMessage = status == .resolved ? "Emergency session resolved." : "Emergency session cancelled."
            await refreshAll()
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func flushOfflineLocations() async {
        guard let supabase, let uid = userId, isOnline else { return }
        await locationCoordinator.flushQueuedPoints { points in
            try await supabase.uploadLocationBatch(points: points, ownerId: uid)
        }
        await refreshAll()
    }

    func uploadRecordedArtifact(_ artifact: RecordedEvidenceArtifact, retentionDays: Int) async {
        guard let supabase, let uid = userId, let active = activeSession else { return }
        isBusy = true
        defer { isBusy = false }

        do {
            try await supabase.uploadEvidence(
                ownerId: uid,
                sessionId: active.id,
                mediaType: artifact.mediaType,
                data: artifact.data,
                mimeType: artifact.mimeType,
                durationSeconds: artifact.durationSeconds,
                sha256Hex: artifact.sha256Hex,
                retentionDays: retentionDays
            )
            statusMessage = "Evidence uploaded privately (SHA-256: \(artifact.sha256Hex.prefix(12))...)."
            await refreshAll()
        } catch {
            errorMessage = "Evidence upload failed: \(error.localizedDescription)"
        }
    }

    func serviceOrError() -> SupabaseService? {
        supabase
    }

    private func applySession(_ session: Session?) {
        if let session {
            isAuthenticated = true
            userId = session.user.id
            userEmail = session.user.email ?? ""
        } else {
            isAuthenticated = false
            userId = nil
            userEmail = ""
            profile = nil
            contacts = []
            sessions = []
            notificationLogs = []
            evidenceFiles = []
            outgoingInvitations = []
            outgoingGrants = []
            incomingInvitations = []
            sharedData = []
        }
    }
}
