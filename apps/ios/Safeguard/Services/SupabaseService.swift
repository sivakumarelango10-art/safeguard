import Foundation
import Supabase

enum SafeguardConfigError: LocalizedError {
    case missingCredentials

    var errorDescription: String? {
        "Supabase URL or publishable key is missing in Info.plist / xcconfig. Never bundle secret keys in the iOS app."
    }
}

struct NotifyDispatchResponse: Codable {
    let simulated: Bool?
    let mode: String?
    let requested: Int?
    let acceptedByProvider: Int?
    let failed: Int?
    let note: String?
}

struct CreatedInvitationResult: Codable {
    let invitationId: UUID
    let inviteToken: String
    let invitedEmail: String
    let expiresAt: Date

    enum CodingKeys: String, CodingKey {
        case invitationId = "invitation_id"
        case inviteToken = "invite_token"
        case invitedEmail = "invited_email"
        case expiresAt = "expires_at"
    }
}

struct GuardianSharedEnvelope: Codable {
    let grants: [GuardianSharedGrantData]
}

@MainActor
final class SupabaseService {
    let client: SupabaseClient

    init() throws {
        guard
            let urlString = Bundle.main.object(forInfoDictionaryKey: "SUPABASE_URL") as? String,
            let url = URL(string: urlString.trimmingCharacters(in: .whitespacesAndNewlines)),
            let key = (Bundle.main.object(forInfoDictionaryKey: "SUPABASE_PUBLISHABLE_KEY") as? String)?
                .trimmingCharacters(in: .whitespacesAndNewlines),
            !key.isEmpty,
            !key.contains("REPLACE_ME")
        else {
            throw SafeguardConfigError.missingCredentials
        }

        self.client = SupabaseClient(
            supabaseURL: url,
            supabaseKey: key,
            options: SupabaseClientOptions(
                auth: .init(storage: KeychainAuthStorage())
            )
        )
    }

    func sendMagicLink(email: String, inviteToken: String?) async throws {
        var redirectString = "safeguard://auth-callback"
        if let inviteToken, !inviteToken.isEmpty {
            let encoded = inviteToken.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? inviteToken
            redirectString += "?invite=\(encoded)"
        }
        try await client.auth.signInWithOTP(
            email: email.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
            redirectTo: URL(string: redirectString)
        )
    }

    func handleIncomingURL(_ url: URL) async throws {
        try await client.auth.session(from: url)
    }

    func signOut() async throws {
        try await client.auth.signOut()
    }

    func fetchProfile(userId: UUID) async throws -> UserProfile? {
        let rows: [UserProfile] = try await client
            .from("profiles")
            .select("id,full_name,phone_number,created_at")
            .eq("id", value: userId.uuidString)
            .limit(1)
            .execute()
            .value
        return rows.first
    }

    func updateProfileName(userId: UUID, fullName: String) async throws {
        try await client
            .from("profiles")
            .update(["full_name": fullName.trimmingCharacters(in: .whitespacesAndNewlines)])
            .eq("id", value: userId.uuidString)
            .execute()
    }

    func fetchContacts(userId: UUID) async throws -> [TrustedContact] {
        try await client
            .from("trusted_contacts")
            .select()
            .eq("owner_id", value: userId.uuidString)
            .order("slot")
            .execute()
            .value
    }

    func addContact(
        ownerId: UUID,
        slot: Int,
        name: String,
        phone: String,
        relationship: String?,
        whatsappOptIn: Bool
    ) async throws {
        struct InsertContact: Encodable {
            let owner_id: UUID
            let slot: Int
            let contact_name: String
            let phone_number: String
            let relationship: String?
            let whatsapp_opt_in: Bool
            let is_active: Bool
        }
        try await client
            .from("trusted_contacts")
            .insert(
                InsertContact(
                    owner_id: ownerId,
                    slot: slot,
                    contact_name: name,
                    phone_number: phone,
                    relationship: relationship,
                    whatsapp_opt_in: whatsappOptIn,
                    is_active: true
                )
            )
            .execute()
    }

    func deactivateContact(id: UUID, ownerId: UUID) async throws {
        try await client
            .from("trusted_contacts")
            .update(["is_active": false])
            .eq("id", value: id.uuidString)
            .eq("owner_id", value: ownerId.uuidString)
            .execute()
    }

    func fetchSessions(userId: UUID) async throws -> [EmergencySession] {
        try await client
            .from("emergency_sessions")
            .select()
            .eq("owner_id", value: userId.uuidString)
            .order("started_at", ascending: false)
            .limit(10)
            .execute()
            .value
    }

    func createEmergencySession(
        ownerId: UUID,
        isTestMode: Bool,
        locationStatus: SessionLocationStatus,
        latitude: Double?,
        longitude: Double?,
        accuracyM: Double?,
        batteryPercent: Int?
    ) async throws -> EmergencySession {
        struct InsertSession: Encodable {
            let owner_id: UUID
            let status: String
            let is_test_mode: Bool
            let location_status: String
            let last_latitude: Double?
            let last_longitude: Double?
            let last_accuracy_m: Double?
            let device_battery_percent: Int?
        }

        let created: EmergencySession = try await client
            .from("emergency_sessions")
            .insert(
                InsertSession(
                    owner_id: ownerId,
                    status: "active",
                    is_test_mode: isTestMode,
                    location_status: locationStatus.rawValue,
                    last_latitude: latitude,
                    last_longitude: longitude,
                    last_accuracy_m: accuracyM,
                    device_battery_percent: batteryPercent
                )
            )
            .select()
            .single()
            .execute()
            .value
        return created
    }

    func uploadLocationBatch(points: [LocationPointPayload], ownerId: UUID) async throws {
        guard !points.isEmpty else { return }
        try await client.from("location_points").insert(points).execute()

        if let latest = points.last {
            struct UpdateLatest: Encodable {
                let last_latitude: Double
                let last_longitude: Double
                let last_accuracy_m: Double?
                let location_status: String
            }
            try await client
                .from("emergency_sessions")
                .update(
                    UpdateLatest(
                        last_latitude: latest.latitude,
                        last_longitude: latest.longitude,
                        last_accuracy_m: latest.accuracyM,
                        location_status: SessionLocationStatus.tracking.rawValue
                    )
                )
                .eq("id", value: latest.sessionId.uuidString)
                .eq("owner_id", value: ownerId.uuidString)
                .eq("status", value: "active")
                .execute()
        }
    }

    func updateLocationStatus(sessionId: UUID, ownerId: UUID, status: SessionLocationStatus) async throws {
        try await client
            .from("emergency_sessions")
            .update(["location_status": status.rawValue])
            .eq("id", value: sessionId.uuidString)
            .eq("owner_id", value: ownerId.uuidString)
            .eq("status", value: "active")
            .execute()
    }

    func closeSession(
        sessionId: UUID,
        ownerId: UUID,
        status: EmergencySessionStatus,
        note: String?
    ) async throws {
        struct ClosePayload: Encodable {
            let status: String
            let ended_at: Date
            let resolution_note: String?
        }
        try await client
            .from("emergency_sessions")
            .update(ClosePayload(status: status.rawValue, ended_at: Date(), resolution_note: note))
            .eq("id", value: sessionId.uuidString)
            .eq("owner_id", value: ownerId.uuidString)
            .eq("status", value: "active")
            .execute()
    }

    func dispatchNotifications(sessionId: UUID, isTestMode: Bool) async throws -> NotifyDispatchResponse {
        struct Body: Encodable {
            let sessionId: String
            let idempotencyKey: String
            let dryRun: Bool
        }
        let idempotencyKey = "\(isTestMode ? "ios_test" : "ios_live")_\(UUID().uuidString.replacingOccurrences(of: "-", with: ""))"
        return try await client.functions.invoke(
            "notify-whatsapp",
            options: FunctionInvokeOptions(
                body: Body(sessionId: sessionId.uuidString, idempotencyKey: idempotencyKey, dryRun: isTestMode)
            )
        )
    }

    func fetchNotificationLogs(sessionId: UUID) async throws -> [NotificationLog] {
        try await client
            .from("notification_logs")
            .select()
            .eq("session_id", value: sessionId.uuidString)
            .order("created_at", ascending: false)
            .execute()
            .value
    }

    func fetchEvidenceFiles(ownerId: UUID) async throws -> [EvidenceFile] {
        try await client
            .from("evidence_files")
            .select()
            .eq("owner_id", value: ownerId.uuidString)
            .is("deleted_at", value: nil)
            .order("created_at", ascending: false)
            .execute()
            .value
    }

    func uploadEvidence(
        ownerId: UUID,
        sessionId: UUID,
        mediaType: String,
        data: Data,
        mimeType: String,
        durationSeconds: Int,
        sha256Hex: String,
        retentionDays: Int
    ) async throws {
        let ext = mimeType.contains("mp4") ? "mp4" : "m4a"
        let storagePath = "\(ownerId.uuidString.lowercased())/\(sessionId.uuidString.lowercased())/\(UUID().uuidString.lowercased()).\(ext)"

        try await client.storage
            .from("emergency-evidence")
            .upload(
                storagePath,
                data: data,
                options: FileOptions(contentType: mimeType, upsert: false)
            )

        struct MetaInsert: Encodable {
            let session_id: UUID
            let owner_id: UUID
            let media_type: String
            let storage_path: String
            let duration_seconds: Int
            let sha256: String
            let mime_type: String
            let file_size_bytes: Int
            let retention_days: Int
        }

        do {
            try await client
                .from("evidence_files")
                .insert(
                    MetaInsert(
                        session_id: sessionId,
                        owner_id: ownerId,
                        media_type: mediaType,
                        storage_path: storagePath,
                        duration_seconds: durationSeconds,
                        sha256: sha256Hex,
                        mime_type: mimeType,
                        file_size_bytes: data.count,
                        retention_days: retentionDays
                    )
                )
                .execute()
        } catch {
            try? await client.storage.from("emergency-evidence").remove(paths: [storagePath])
            throw error
        }
    }

    func deleteEvidence(file: EvidenceFile, ownerId: UUID) async throws {
        try await client.storage.from("emergency-evidence").remove(paths: [file.storagePath])
        try await client
            .from("evidence_files")
            .delete()
            .eq("id", value: file.id.uuidString)
            .eq("owner_id", value: ownerId.uuidString)
            .execute()
    }

    func createGuardianInvitation(
        email: String,
        label: String,
        sessions: Bool,
        liveLocation: Bool,
        history: Bool,
        evidence: Bool
    ) async throws -> CreatedInvitationResult {
        struct Params: Encodable {
            let p_invited_email: String
            let p_guardian_label: String
            let p_scope_view_sessions: Bool
            let p_scope_view_live_location: Bool
            let p_scope_view_location_history: Bool
            let p_scope_view_evidence: Bool
            let p_expires_hours: Int
        }
        return try await client
            .rpc(
                "create_guardian_invitation",
                params: Params(
                    p_invited_email: email,
                    p_guardian_label: label,
                    p_scope_view_sessions: sessions,
                    p_scope_view_live_location: liveLocation,
                    p_scope_view_location_history: history,
                    p_scope_view_evidence: evidence,
                    p_expires_hours: 168
                )
            )
            .execute()
            .value
    }

    func fetchOutgoingInvitations(ownerId: UUID) async throws -> [GuardianInvitation] {
        try await client
            .from("guardian_invitations")
            .select("id,owner_id,invited_email,guardian_label,scope_view_sessions,scope_view_live_location,scope_view_location_history,scope_view_evidence,status,expires_at,created_at")
            .eq("owner_id", value: ownerId.uuidString)
            .order("created_at", ascending: false)
            .execute()
            .value
    }

    func fetchOutgoingGrants(ownerId: UUID) async throws -> [GuardianGrant] {
        try await client
            .from("guardian_grants")
            .select()
            .eq("owner_id", value: ownerId.uuidString)
            .eq("status", value: "active")
            .execute()
            .value
    }

    func fetchPendingIncomingInvitations() async throws -> [PendingIncomingInvitation] {
        try await client.rpc("get_pending_guardian_invitations").execute().value
    }

    func acceptGuardianInvitation(invitationId: UUID?, token: String?) async throws {
        struct Params: Encodable {
            let p_invitation_id: UUID?
            let p_token: String?
        }
        try await client
            .rpc("accept_guardian_invitation", params: Params(p_invitation_id: invitationId, p_token: token))
            .execute()
    }

    func declineGuardianInvitation(invitationId: UUID) async throws {
        try await client
            .rpc("decline_guardian_invitation", params: ["p_invitation_id": invitationId.uuidString])
            .execute()
    }

    func revokeGuardianGrant(grantId: UUID) async throws {
        try await client
            .rpc("revoke_guardian_grant", params: ["p_grant_id": grantId.uuidString])
            .execute()
    }

    func fetchGuardianSharedData() async throws -> [GuardianSharedGrantData] {
        let envelope: GuardianSharedEnvelope = try await client
            .rpc("get_guardian_shared_data")
            .execute()
            .value
        return envelope.grants
    }

    func exportMyDataJSON() async throws -> Data {
        try await client.rpc("export_my_safeguard_data").execute().data
    }

    func deleteAccount(confirmationPhrase: String) async throws {
        struct DeleteBody: Encodable {
            let confirmation: String
        }
        try await client.functions.invoke(
            "delete-account",
            options: FunctionInvokeOptions(body: DeleteBody(confirmation: confirmationPhrase))
        )
    }
}
