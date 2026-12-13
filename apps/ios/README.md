# SAFEGUARD Native iOS Client (`apps/ios`)

> **Important Environment Status:** These SwiftUI source files and project configuration were authored on Windows. No Xcode build, Swift compiler execution, simulator run, or physical iPhone test could be performed in this Windows environment. Do not rely on the iOS app for safety use until compiled and verified on a physical iPhone.

## Structure

- `project.yml` — XcodeGen specification for `Safeguard.xcodeproj` (iOS 17.0+, `supabase-swift` dependency, `Safeguard` app + `SafeguardTests`)
- `Package.swift` — Swift Package definition for `SafeguardCore` (`Models`, `PhoneValidator`, `LocationFreshness`, `OfflineLocationQueue`) and `SafeguardCoreTests`
- `Safeguard/Info.plist` — Required usage descriptions (`NSLocationWhenInUseUsageDescription`, `NSLocationAlwaysAndWhenInUseUsageDescription`, `NSMicrophoneUsageDescription`, `NSCameraUsageDescription`), `UIBackgroundModes` (`location`, `audio` solely for user-initiated visible capture), `tel` URL scheme query, `safeguard://` URL scheme
- `Safeguard/Safeguard.entitlements` — Associated Domains (`applinks:$(SAFEGUARD_APP_DOMAIN)`) and Keychain access group
- `Safeguard/Config/Debug.xcconfig.example` — Public configuration template (never put `SUPABASE_SECRET_KEY` or `service_role` keys in iOS config)
- `Safeguard/Services/` — `KeychainAuthStorage`, `SupabaseService`, `LocationCoordinator` (`CLLocationManager` + offline persistence), `EvidenceRecorderService` (visible `AVAudioRecorder` / `AVCaptureSession` + `CryptoKit.SHA256`), `NotificationManager`
- `Safeguard/Views/` — `AuthView`, `SOSDashboardView`, `ContactsView`, `EvidenceCaptureView`, `GuardianAccessView`, `AccountPrivacyView`

## Xcode Setup on macOS

1. Install Xcode 15.4+ (or Xcode 16+) and XcodeGen (`brew install xcodegen`).
2. Copy `Safeguard/Config/Debug.xcconfig.example` to `Safeguard/Config/Debug.xcconfig` (gitignored) and enter `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, and your Associated Domain.
3. From `apps/ios`:
   ```bash
   swift test                     # Runs SafeguardCoreTests on macOS
   xcodegen generate              # Generates Safeguard.xcodeproj
   open Safeguard.xcodeproj
   ```
4. Configure your Apple Developer signing team and add `safeguard://auth-callback` (plus your Universal Link domain) to Supabase Auth **Redirect URLs**.
5. Connect a physical iPhone via USB and run the `Safeguard` scheme.

## Mandatory Physical-Device Verification Checklist (Requires macOS + iPhone)

- [ ] `swift test` and `xcodebuild test` pass on macOS.
- [ ] Magic-link OTP callback (`safeguard://auth-callback`) restores session and persists tokens in iOS Keychain across app kills.
- [ ] `WhenInUse` -> `Always` permission transitions, denial fallback (SOS still activates without coordinates), and blue background-location indicator behave accurately.
- [ ] 30+ minute locked-screen location tracking test with Low Power Mode toggled and offline cellular drop + reconnect replay.
- [ ] Honest behavior when force-quit from App Switcher (OS halts updates; user-facing messaging accurately states this).
- [ ] Visible audio/video capture starts only after explicit consent toggle, displays red recording indicator, writes `SHA-256` matching Storage upload, and deletes cleanly.
- [ ] Explicit `tel://112` button opens dialer only on user tap.
- [ ] VoiceOver navigation and Dynamic Type scaling verified across all 5 tabs.
