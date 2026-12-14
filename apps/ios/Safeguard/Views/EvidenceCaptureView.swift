import SwiftUI

struct EvidenceCaptureView: View {
    @EnvironmentObject var appState: AppState
    @State private var mediaType: String = "audio"
    @State private var retentionDays: Int = 30
    @State private var consentConfirmed = false

    var body: some View {
        NavigationStack {
            List {
                Section("Consent & Visibility Rules") {
                    Text("Recording starts only when you tap Start and displays a visible indicator throughout capture. Never record patients or others without informed consent and lawful authority.")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }

                if appState.activeSession != nil {
                    Section("Visible Capture") {
                        Picker("Capture Mode", selection: $mediaType) {
                            Text("Audio Only").tag("audio")
                            Text("Video + Audio").tag("video")
                        }
                        .pickerStyle(.segmented)
                        .disabled(appState.recorderService.isRecording)

                        Picker("Retention Window", selection: $retentionDays) {
                            Text("7 days").tag(7)
                            Text("30 days").tag(30)
                            Text("90 days").tag(90)
                        }
                        .disabled(appState.recorderService.isRecording)

                        Toggle("I confirm visible OS permission and lawful recording consent", isOn: $consentConfirmed)
                            .disabled(appState.recorderService.isRecording)

                        if appState.recorderService.isRecording {
                            HStack {
                                Circle().fill(.red).frame(width: 10, height: 10)
                                Text("RECORDING LIVE · \(appState.recorderService.elapsedSeconds)s")
                                    .font(.headline)
                                    .foregroundStyle(.red)
                            }
                            Button("Stop & Upload Evidence") {
                                Task { await stopAndUpload() }
                            }
                            .buttonStyle(.borderedProminent)
                        } else {
                            Button("Start Visible \(mediaType == "video" ? "Video" : "Audio") Recording") {
                                Task { await startCapture() }
                            }
                            .buttonStyle(.borderedProminent)
                            .tint(.red)
                            .disabled(!consentConfirmed || appState.isBusy)
                        }
                    }
                } else {
                    Section {
                        Text("Start an emergency SOS session to capture new evidence.")
                            .foregroundStyle(.secondary)
                    }
                }

                Section("Private Evidence Files (\(appState.evidenceFiles.count))") {
                    ForEach(appState.evidenceFiles) { file in
                        VStack(alignment: .leading, spacing: 4) {
                            HStack {
                                Text(file.mediaType.uppercased()).font(.headline)
                                if file.retentionHold {
                                    Text("HOLD").font(.caption2.bold()).padding(4).background(.orange.opacity(0.2)).clipShape(Capsule())
                                }
                            }
                            Text("Expires \(file.retentionUntil.formatted(date: .abbreviated, time: .omitted)) · \(file.deletionStatus)")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                            if let sha = file.sha256 {
                                Text("SHA-256: \(sha.prefix(20))...")
                                    .font(.caption2.monospaced())
                                    .foregroundStyle(.secondary)
                            }
                        }
                        .swipeActions {
                            Button("Delete", role: .destructive) {
                                Task {
                                    guard let svc = appState.serviceOrError(), let uid = appState.userId else { return }
                                    do {
                                        try await svc.deleteEvidence(file: file, ownerId: uid)
                                        await appState.refreshAll()
                                    } catch {
                                        appState.errorMessage = error.localizedDescription
                                    }
                                }
                            }
                        }
                    }
                }
            }
            .navigationTitle("Evidence")
            .refreshable { await appState.refreshAll() }
        }
    }

    private func startCapture() async {
        do {
            if mediaType == "video" {
                try await appState.recorderService.startVideoRecording(consentConfirmed: consentConfirmed)
            } else {
                try await appState.recorderService.startAudioRecording(consentConfirmed: consentConfirmed)
            }
        } catch {
            appState.errorMessage = error.localizedDescription
        }
    }

    private func stopAndUpload() async {
        do {
            let artifact: RecordedEvidenceArtifact
            if appState.recorderService.activeMediaType == "video" {
                artifact = try await appState.recorderService.stopVideoRecording()
            } else {
                artifact = try appState.recorderService.stopAudioRecording()
            }
            await appState.uploadRecordedArtifact(artifact, retentionDays: retentionDays)
        } catch {
            appState.errorMessage = error.localizedDescription
        }
    }
}
