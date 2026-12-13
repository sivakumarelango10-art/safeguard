# SAFEGUARD Native iOS Architecture & Implementation Plan (Phase 7)

> **Status:** Architectural plan only. No SwiftUI source files have been compiled or tested on iOS yet (development so far occurred on Windows without Xcode or a physical iPhone). Do not claim mobile readiness until physical-device verification is complete.

## 1. Why Native iOS Is Required

Safari / Web PWAs on iOS suspend JavaScript timers, `navigator.geolocation.watchPosition`, and `MediaRecorder` shortly after the browser moves to the background or the screen locks. A personal-safety companion for someone visiting patients requires native iOS capabilities for best-effort background location updates, resilient offline queuing, Keychain-backed authentication, and visible native capture controls.

## 2. Proposed Workspace Structure

```text
apps/ios/
├── Safeguard.xcodeproj
└── Safeguard/
    ├── App/
    │   ├── SafeguardApp.swift
    │   └── AppConfiguration.swift        # Reads SUPABASE_URL + publishable key from xcconfig/Info.plist
    ├── Auth/
    │   ├── AuthService.swift             # supabase-swift magic link + Universal Links + Keychain session
    │   └── KeychainStore.swift
    ├── SOS/
    │   ├── SOSViewModel.swift            # Two-step / slide-to-activate SOS, Safe Test Mode, 112 tel:// link
    │   ├── LocationManager.swift         # CLLocationManager wrapper + freshness tracking
    │   └── OfflinePointStore.swift       # SwiftData / SQLite retry queue for location_points
    ├── Contacts/
    │   ├── ContactsView.swift            # 4-slot trusted contacts CRUD + E.164 normalization
    │   └── GuardianView.swift            # Invitations, explicit acceptance, scoped guardian feed
    ├── Evidence/
    │   ├── CaptureView.swift             # Visible user-initiated AVAudioRecorder / AVCaptureSession
    │   └── EvidenceUploader.swift        # SHA-256 hashing + background URLSession upload
    └── Info.plist
```

## 3. Security & Backend Alignment

- **Client credentials**: Bundle only `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` (`sb_publishable_...`). Never bundle `SUPABASE_SECRET_KEY`, `service_role`, or Meta tokens in the iOS app.
- **Session storage**: Persist Supabase Auth refresh/access tokens in the iOS Keychain (`kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`) so sessions survive app restarts without storing secrets in `UserDefaults`.
- **Universal Links**: Configure Associated Domains (`applinks:<your-domain>`) for both magic-link login callbacks and `/?invite=<token>` guardian invitation links.
- **Row Level Security**: Reuse the exact Postgres schema and RLS policies in `supabase/migrations/` (`profiles`, `trusted_contacts`, `emergency_sessions`, `location_points`, `evidence_files`, `guardian_invitations`, `guardian_grants`, `guardian_audit_logs`, `emergency-evidence` private Storage bucket).

## 4. Location Permissions & Best-Effort Background Tracking

1. **Transparent pre-prompt**: Explain why SAFEGUARD needs location access before triggering system dialogs.
2. **Progressive authorization**:
   - Request `requestWhenInUseAuthorization()` first (`NSLocationWhenInUseUsageDescription`).
   - Request `requestAlwaysAuthorization()` (`NSLocationAlwaysAndWhenInUseUsageDescription`) only when enabling emergency sharing, explaining background behavior clearly.
3. **Background configuration (`Info.plist` & `CLLocationManager`)**:
   - Enable `UIBackgroundModes`: `location` (and `audio` only when visible recording is actively running, never silently).
   - Set `allowsBackgroundLocationUpdates = true`, `showsBackgroundLocationIndicator = true` (visible blue status indicator), `pausesLocationUpdatesAutomatically = false`, and `activityType = .otherNavigation` / `.fitness` during an active SOS session only. Stop updates immediately upon session resolution/cancellation.
4. **Honest platform boundaries**:
   - Low Power Mode, weak cellular signal, Airplane Mode, OS thermal pressure, or the user force-quitting the app from the App Switcher can interrupt background updates.
   - Buffer unsent coordinates in local SwiftData/SQLite and replay them chronologically into `location_points` once connectivity returns.
   - Include `device_battery_percent` (`UIDevice.current.batteryLevel`) updates on `emergency_sessions` while active.

## 5. Consent-First Visible Audio & Video Evidence

- **Strict non-covert rule**: Recording must NEVER start silently or automatically without explicit user initiation.
- **Permissions**: Declare `NSMicrophoneUsageDescription` and `NSCameraUsageDescription` in `Info.plist`.
- **Visible UI indicators**: Display a prominent red recording banner, live timer, and system microphone/camera status dots throughout capture; optionally mirror active session status via a Lock Screen Live Activity (`ActivityKit`) without hiding capture state.
- **Consent & legal notice**: Show an explicit notice before first recording reminding the user to comply with informed-consent and applicable recording laws around patients and household members.
- **Integrity & private upload**:
  - Write temporary media encrypted with `FileProtectionType.completeUnlessOpen` inside the app sandbox.
  - Compute SHA-256 via `CryptoKit.SHA256` before uploading to `<user_id>/<session_id>/<uuid>.<ext>` in `emergency-evidence` via background `URLSession`.
  - Insert `evidence_files` metadata with explicit `consent_confirmed_at` and user-chosen `retention_days` (7, 30, or 90 days), and delete temporary local files once verified uploaded.

## 6. SOS UX, Safe Test Mode, and 112 Call Initiation

- **Accidental tap protection**: Use a slide-to-activate or hold-to-confirm control with a clear **Safe Test Mode** toggle (`is_test_mode = true`) so testing never triggers live WhatsApp dispatches.
- **112 emergency call**: Present an explicit button opening `tel://112` via `UIApplication.shared.open` only when intentionally tapped by the user. Never auto-dial emergency numbers.
- **Push notifications (future)**: Register APNs device tokens in a dedicated user-owned table and trigger high-priority alerts via a server-side Edge Function when an emergency starts for accepted guardians.

## 7. Mandatory Physical-Device Verification Matrix

Before ANY real-world safety deployment, verify on a physical iPhone (not only Xcode Simulator):

1. Magic-link sign-in and Keychain persistence across app restart and airplane-mode launch.
2. When-In-Use vs Always permission denial fallback (SOS still starts without GPS and clearly reports missing coordinates).
3. Background location updates for 30+ minutes with screen locked, Low Power Mode on/off, and cellular handoffs.
4. Offline GPS buffering and automatic replay on cellular recovery.
5. Force-quit recovery behavior and honest user messaging.
6. Visible audio/video recording start/stop, SHA-256 match between device and `evidence_files`, upload retry after network drop, and deletion from both UI and Storage.
7. End-to-end WhatsApp template delivery + Meta delivery webhook status propagation (`sent` -> `delivered` -> `read`).
8. Guardian invitation acceptance, scope restriction enforcement, and immediate revocation on a second account.
