export type ProfileData = {
  id: string;
  full_name: string;
  phone_number: string | null;
  created_at: string;
};

export type Contact = {
  id: string;
  slot: number;
  contact_name: string;
  phone_number: string;
  relationship: string | null;
  whatsapp_opt_in: boolean;
  whatsapp_opt_in_at: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
};

export type EmergencySessionStatus = "active" | "resolved" | "cancelled";
export type SessionLocationStatus =
  | "pending"
  | "tracking"
  | "permission_denied"
  | "unavailable"
  | "error"
  | "stopped";

export type EmergencySession = {
  id: string;
  status: EmergencySessionStatus;
  is_test_mode: boolean;
  location_status: SessionLocationStatus;
  recording_status: "not_started" | "recording" | "uploading" | "uploaded" | "failed";
  started_at: string;
  ended_at: string | null;
  last_location_at: string | null;
  last_latitude: number | null;
  last_longitude: number | null;
  last_accuracy_m: number | null;
  resolution_note: string | null;
};

export type NotificationLog = {
  id: string;
  session_id: string;
  contact_id: string | null;
  channel: string;
  status: "queued" | "sent" | "delivered" | "read" | "failed" | "simulated" | "skipped";
  is_test_mode: boolean;
  attempt_count: number;
  provider_message_id: string | null;
  provider_status: string | null;
  provider_error_code: string | null;
  error_message: string | null;
  sent_at: string | null;
  delivered_at: string | null;
  read_at: string | null;
  created_at: string;
};

export type EvidenceFile = {
  id: string;
  session_id: string;
  owner_id: string;
  media_type: "audio" | "video";
  storage_path: string;
  duration_seconds: number | null;
  sha256: string | null;
  mime_type: string | null;
  file_size_bytes: number | null;
  consent_confirmed_at: string;
  retention_days: 7 | 30 | 90;
  retention_until: string;
  retention_hold: boolean;
  retention_hold_reason: string | null;
  deletion_status: "active" | "purged" | "failed";
  deletion_attempts: number;
  last_deletion_error: string | null;
  uploaded_at: string | null;
  created_at: string;
  deleted_at: string | null;
};

export type RetentionHealth = {
  due_count: number;
  held_count: number;
  failed_count: number;
  last_run: {
    status: string;
    trigger_source: string;
    scanned_count: number;
    purged_count: number;
    failed_count: number;
    skipped_hold_count: number;
    started_at: string;
    completed_at: string | null;
  } | null;
};

export type GuardianInvitation = {
  id: string;
  owner_id: string;
  invited_email: string;
  guardian_label: string;
  scope_view_sessions: boolean;
  scope_view_live_location: boolean;
  scope_view_location_history: boolean;
  scope_view_evidence: boolean;
  status: "pending" | "accepted" | "declined" | "revoked" | "expired";
  expires_at: string;
  accepted_by: string | null;
  accepted_at: string | null;
  revoked_at: string | null;
  created_at: string;
};

export type PendingIncomingInvitation = {
  id: string;
  owner_id: string;
  owner_name: string;
  invited_email: string;
  guardian_label: string;
  scope_view_sessions: boolean;
  scope_view_live_location: boolean;
  scope_view_location_history: boolean;
  scope_view_evidence: boolean;
  expires_at: string;
  created_at: string;
};

export type GuardianGrant = {
  id: string;
  owner_id: string;
  guardian_user_id: string;
  guardian_label: string;
  guardian_email: string;
  can_view_sessions: boolean;
  can_view_live_location: boolean;
  can_view_location_history: boolean;
  can_view_evidence: boolean;
  status: "active" | "revoked";
  granted_at: string;
  revoked_at: string | null;
};

export type GuardianAuditLog = {
  id: string;
  owner_id: string;
  actor_user_id: string | null;
  grant_id: string | null;
  invitation_id: string | null;
  session_id: string | null;
  event_type: string;
  metadata: Record<string, unknown>;
  created_at: string;
};

export type GuardianSharedLocationPoint = {
  id: number;
  latitude: number;
  longitude: number;
  accuracy_m: number | null;
  captured_at: string;
};

export type GuardianSharedEvidenceFile = {
  id: string;
  media_type: "audio" | "video";
  storage_path: string;
  duration_seconds: number | null;
  sha256: string | null;
  mime_type: string | null;
  file_size_bytes: number | null;
  retention_until: string;
  created_at: string;
};

export type GuardianSharedSession = {
  id: string;
  status: EmergencySessionStatus;
  is_test_mode: boolean;
  started_at: string;
  ended_at: string | null;
  location_status: SessionLocationStatus;
  recording_status: string;
  last_location_at: string | null;
  last_latitude: number | null;
  last_longitude: number | null;
  last_accuracy_m: number | null;
  location_points: GuardianSharedLocationPoint[];
  evidence_files: GuardianSharedEvidenceFile[];
};

export type GuardianSharedGrantData = {
  grant_id: string;
  owner_id: string;
  owner_name: string;
  guardian_label: string;
  can_view_sessions: boolean;
  can_view_live_location: boolean;
  can_view_location_history: boolean;
  can_view_evidence: boolean;
  granted_at: string;
  sessions: GuardianSharedSession[];
};
