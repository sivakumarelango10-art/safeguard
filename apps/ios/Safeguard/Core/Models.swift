import Foundation

public struct UserProfile: Codable, Identifiable, Sendable {
    public let id: UUID
    public var fullName: String
    public var phoneNumber: String?
    public let createdAt: Date

    enum CodingKeys: String, CodingKey {
        case id
        case fullName = "full_name"
        case phoneNumber = "phone_number"
        case createdAt = "created_at"
    }
}

public struct TrustedContact: Codable, Identifiable, Sendable {
    public let id: UUID
    public let ownerId: UUID
    public var slot: Int
    public var contactName: String
    public var phoneNumber: String
    public var relationship: String?
    public var whatsappOptIn: Bool
    public var whatsappOptInAt: Date?
    public var isActive: Bool
    public let createdAt: Date
    public let updatedAt: Date

    enum CodingKeys: String, CodingKey {
        case id
        case ownerId = "owner_id"
        case slot
        case contactName = "contact_name"
        case phoneNumber = "phone_number"
        case relationship
        case whatsappOptIn = "whatsapp_opt_in"
        case whatsappOptInAt = "whatsapp_opt_in_at"
        case isActive = "is_active"
        case createdAt = "created_at"
        case updatedAt = "updated_at"
    }
}

public enum EmergencySessionStatus: String, Codable, Sendable {
    case active
    case resolved
    case cancelled
}

public enum SessionLocationStatus: String, Codable, Sendable {
    case pending
    case tracking
    case permissionDenied = "permission_denied"
    case unavailable
    case error
    case stopped
}

public struct EmergencySession: Codable, Identifiable, Sendable {
    public let id: UUID
    public let ownerId: UUID
    public var status: EmergencySessionStatus
    public let isTestMode: Bool
    public var locationStatus: SessionLocationStatus
    public var recordingStatus: String
    public let startedAt: Date
    public var endedAt: Date?
    public var lastLocationAt: Date?
    public var lastLatitude: Double?
    public var lastLongitude: Double?
    public var lastAccuracyM: Double?
    public var deviceBatteryPercent: Int?
    public var resolutionNote: String?

    enum CodingKeys: String, CodingKey {
        case id
        case ownerId = "owner_id"
        case status
        case isTestMode = "is_test_mode"
        case locationStatus = "location_status"
        case recordingStatus = "recording_status"
        case startedAt = "started_at"
        case endedAt = "ended_at"
        case lastLocationAt = "last_location_at"
        case lastLatitude = "last_latitude"
        case lastLongitude = "last_longitude"
        case lastAccuracyM = "last_accuracy_m"
        case deviceBatteryPercent = "device_battery_percent"
        case resolutionNote = "resolution_note"
    }
}

public struct LocationPointPayload: Codable, Equatable, Sendable {
    public let sessionId: UUID
    public let latitude: Double
    public let longitude: Double
    public let accuracyM: Double?
    public let capturedAt: Date

    public init(sessionId: UUID, latitude: Double, longitude: Double, accuracyM: Double?, capturedAt: Date = Date()) {
        self.sessionId = sessionId
        self.latitude = latitude
        self.longitude = longitude
        self.accuracyM = accuracyM
        self.capturedAt = capturedAt
    }

    enum CodingKeys: String, CodingKey {
        case sessionId = "session_id"
        case latitude
        case longitude
        case accuracyM = "accuracy_m"
        case capturedAt = "captured_at"
    }
}

public struct NotificationLog: Codable, Identifiable, Sendable {
    public let id: UUID
    public let sessionId: UUID
    public let contactId: UUID?
    public let channel: String
    public let status: String
    public let isTestMode: Bool
    public let attemptCount: Int
    public let providerStatus: String?
    public let errorMessage: String?
    public let sentAt: Date?
    public let deliveredAt: Date?
    public let readAt: Date?
    public let createdAt: Date

    enum CodingKeys: String, CodingKey {
        case id
        case sessionId = "session_id"
        case contactId = "contact_id"
        case channel
        case status
        case isTestMode = "is_test_mode"
        case attemptCount = "attempt_count"
        case providerStatus = "provider_status"
        case errorMessage = "error_message"
        case sentAt = "sent_at"
        case deliveredAt = "delivered_at"
        case readAt = "read_at"
        case createdAt = "created_at"
    }
}

public struct EvidenceFile: Codable, Identifiable, Sendable {
    public let id: UUID
    public let sessionId: UUID
    public let ownerId: UUID
    public let mediaType: String
    public let storagePath: String
    public let durationSeconds: Int?
    public let sha256: String?
    public let mimeType: String?
    public let fileSizeBytes: Int64?
    public var retentionDays: Int
    public var retentionUntil: Date
    public var retentionHold: Bool
    public var retentionHoldReason: String?
    public let deletionStatus: String
    public let createdAt: Date

    enum CodingKeys: String, CodingKey {
        case id
        case sessionId = "session_id"
        case ownerId = "owner_id"
        case mediaType = "media_type"
        case storagePath = "storage_path"
        case durationSeconds = "duration_seconds"
        case sha256
        case mimeType = "mime_type"
        case fileSizeBytes = "file_size_bytes"
        case retentionDays = "retention_days"
        case retentionUntil = "retention_until"
        case retentionHold = "retention_hold"
        case retentionHoldReason = "retention_hold_reason"
        case deletionStatus = "deletion_status"
        case createdAt = "created_at"
    }
}

public struct GuardianInvitation: Codable, Identifiable, Sendable {
    public let id: UUID
    public let ownerId: UUID
    public let invitedEmail: String
    public let guardianLabel: String
    public let scopeViewSessions: Bool
    public let scopeViewLiveLocation: Bool
    public let scopeViewLocationHistory: Bool
    public let scopeViewEvidence: Bool
    public let status: String
    public let expiresAt: Date
    public let createdAt: Date

    enum CodingKeys: String, CodingKey {
        case id
        case ownerId = "owner_id"
        case invitedEmail = "invited_email"
        case guardianLabel = "guardian_label"
        case scopeViewSessions = "scope_view_sessions"
        case scopeViewLiveLocation = "scope_view_live_location"
        case scopeViewLocationHistory = "scope_view_location_history"
        case scopeViewEvidence = "scope_view_evidence"
        case status
        case expiresAt = "expires_at"
        case createdAt = "created_at"
    }
}

public struct PendingIncomingInvitation: Codable, Identifiable, Sendable {
    public let id: UUID
    public let ownerId: UUID
    public let ownerName: String
    public let invitedEmail: String
    public let guardianLabel: String
    public let scopeViewSessions: Bool
    public let scopeViewLiveLocation: Bool
    public let scopeViewLocationHistory: Bool
    public let scopeViewEvidence: Bool
    public let expiresAt: Date

    enum CodingKeys: String, CodingKey {
        case id
        case ownerId = "owner_id"
        case ownerName = "owner_name"
        case invitedEmail = "invited_email"
        case guardianLabel = "guardian_label"
        case scopeViewSessions = "scope_view_sessions"
        case scopeViewLiveLocation = "scope_view_live_location"
        case scopeViewLocationHistory = "scope_view_location_history"
        case scopeViewEvidence = "scope_view_evidence"
        case expiresAt = "expires_at"
    }
}

public struct GuardianGrant: Codable, Identifiable, Sendable {
    public let id: UUID
    public let ownerId: UUID
    public let guardianUserId: UUID
    public let guardianLabel: String
    public let guardianEmail: String
    public var canViewSessions: Bool
    public var canViewLiveLocation: Bool
    public var canViewLocationHistory: Bool
    public var canViewEvidence: Bool
    public let status: String
    public let grantedAt: Date

    enum CodingKeys: String, CodingKey {
        case id
        case ownerId = "owner_id"
        case guardianUserId = "guardian_user_id"
        case guardianLabel = "guardian_label"
        case guardianEmail = "guardian_email"
        case canViewSessions = "can_view_sessions"
        case canViewLiveLocation = "can_view_live_location"
        case canViewLocationHistory = "can_view_location_history"
        case canViewEvidence = "can_view_evidence"
        case status
        case grantedAt = "granted_at"
    }
}

public struct GuardianSharedGrantData: Codable, Identifiable, Sendable {
    public var id: UUID { grantId }
    public let grantId: UUID
    public let ownerId: UUID
    public let ownerName: String
    public let guardianLabel: String
    public let canViewSessions: Bool
    public let canViewLiveLocation: Bool
    public let canViewLocationHistory: Bool
    public let canViewEvidence: Bool
    public let grantedAt: Date
    public let sessions: [GuardianSharedSession]

    enum CodingKeys: String, CodingKey {
        case grantId = "grant_id"
        case ownerId = "owner_id"
        case ownerName = "owner_name"
        case guardianLabel = "guardian_label"
        case canViewSessions = "can_view_sessions"
        case canViewLiveLocation = "can_view_live_location"
        case canViewLocationHistory = "can_view_location_history"
        case canViewEvidence = "can_view_evidence"
        case grantedAt = "granted_at"
        case sessions
    }
}

public struct GuardianSharedSession: Codable, Identifiable, Sendable {
    public let id: UUID
    public let status: EmergencySessionStatus
    public let isTestMode: Bool
    public let startedAt: Date
    public let endedAt: Date?
    public let locationStatus: SessionLocationStatus
    public let lastLocationAt: Date?
    public let lastLatitude: Double?
    public let lastLongitude: Double?
    public let lastAccuracyM: Double?

    enum CodingKeys: String, CodingKey {
        case id
        case status
        case isTestMode = "is_test_mode"
        case startedAt = "started_at"
        case endedAt = "ended_at"
        case locationStatus = "location_status"
        case lastLocationAt = "last_location_at"
        case lastLatitude = "last_latitude"
        case lastLongitude = "last_longitude"
        case lastAccuracyM = "last_accuracy_m"
    }
}
