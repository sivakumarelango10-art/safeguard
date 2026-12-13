import AVFoundation
import CryptoKit
import Foundation

struct RecordedEvidenceArtifact {
    let mediaType: String
    let data: Data
    let mimeType: String
    let durationSeconds: Int
    let sha256Hex: String
}

/// Strictly user-initiated, visible evidence recorder. Never starts silently or covertly.
@MainActor
final class EvidenceRecorderService: NSObject, ObservableObject {
    @Published private(set) var isRecording = false
    @Published private(set) var elapsedSeconds = 0
    @Published private(set) var activeMediaType: String?
    @Published private(set) var lastError: String?

    private var audioRecorder: AVAudioRecorder?
    private var captureSession: AVCaptureSession?
    private var movieOutput: AVCaptureMovieFileOutput?
    private var currentFileURL: URL?
    private var startedAt: Date?
    private var timer: Timer?
    private var videoContinuation: CheckedContinuation<RecordedEvidenceArtifact, Error>?

    var previewCaptureSession: AVCaptureSession? { captureSession }

    func startAudioRecording(consentConfirmed: Bool) async throws {
        guard consentConfirmed else {
            throw NSError(domain: "SAFEGUARD", code: 1, userInfo: [
                NSLocalizedDescriptionKey: "Explicit consent acknowledgment is required before recording."
            ])
        }
        guard !isRecording else { return }

        let granted = await AVAudioApplication.requestRecordPermission()
        guard granted else {
            throw NSError(domain: "SAFEGUARD", code: 2, userInfo: [
                NSLocalizedDescriptionKey: "Microphone permission was denied in iOS Settings."
            ])
        }

        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker])
        try session.setActive(true)

        let tempURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("safeguard-\(UUID().uuidString).m4a")

        let settings: [String: Any] = [
            AVFormatIDKey: Int(kAudioFormatMPEG4AAC),
            AVSampleRateKey: 44_100,
            AVNumberOfChannelsKey: 1,
            AVEncoderAudioQualityKey: AVAudioQuality.medium.rawValue,
        ]

        let recorder = try AVAudioRecorder(url: tempURL, settings: settings)
        recorder.record()

        try? FileManager.default.setAttributes(
            [.protectionKey: FileProtectionType.completeUnlessOpen],
            ofItemAtPath: tempURL.path
        )

        audioRecorder = recorder
        currentFileURL = tempURL
        activeMediaType = "audio"
        beginVisibleTimer()
    }

    func stopAudioRecording() throws -> RecordedEvidenceArtifact {
        guard let recorder = audioRecorder, let url = currentFileURL else {
            throw NSError(domain: "SAFEGUARD", code: 3, userInfo: [
                NSLocalizedDescriptionKey: "No active audio recording."
            ])
        }
        recorder.stop()
        try? AVAudioSession.sharedInstance().setActive(false)
        defer { cleanupTemporaryState(url: url) }

        let duration = max(1, Int(Date().timeIntervalSince(startedAt ?? Date())))
        let data = try Data(contentsOf: url)
        let digest = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
        return RecordedEvidenceArtifact(
            mediaType: "audio",
            data: data,
            mimeType: "audio/mp4",
            durationSeconds: duration,
            sha256Hex: digest
        )
    }

    func startVideoRecording(consentConfirmed: Bool) async throws {
        guard consentConfirmed else {
            throw NSError(domain: "SAFEGUARD", code: 1, userInfo: [
                NSLocalizedDescriptionKey: "Explicit consent acknowledgment is required before recording."
            ])
        }
        guard !isRecording else { return }

        let camGranted = await AVCaptureDevice.requestAccess(for: .video)
        let micGranted = await AVAudioApplication.requestRecordPermission()
        guard camGranted && micGranted else {
            throw NSError(domain: "SAFEGUARD", code: 4, userInfo: [
                NSLocalizedDescriptionKey: "Camera and microphone permissions are required for visible video capture."
            ])
        }

        let session = AVCaptureSession()
        session.beginConfiguration()
        session.sessionPreset = .medium

        if let videoDevice = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back),
           let videoInput = try? AVCaptureDeviceInput(device: videoDevice),
           session.canAddInput(videoInput) {
            session.addInput(videoInput)
        }
        if let audioDevice = AVCaptureDevice.default(for: .audio),
           let audioInput = try? AVCaptureDeviceInput(device: audioDevice),
           session.canAddInput(audioInput) {
            session.addInput(audioInput)
        }

        let output = AVCaptureMovieFileOutput()
        guard session.canAddOutput(output) else {
            throw NSError(domain: "SAFEGUARD", code: 5, userInfo: [
                NSLocalizedDescriptionKey: "Unable to configure video file output."
            ])
        }
        session.addOutput(output)
        session.commitConfiguration()
        session.startRunning()

        let tempURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("safeguard-\(UUID().uuidString).mp4")

        captureSession = session
        movieOutput = output
        currentFileURL = tempURL
        activeMediaType = "video"
        beginVisibleTimer()
        output.startRecording(to: tempURL, recordingDelegate: self)
    }

    func stopVideoRecording() async throws -> RecordedEvidenceArtifact {
        guard let output = movieOutput else {
            throw NSError(domain: "SAFEGUARD", code: 6, userInfo: [
                NSLocalizedDescriptionKey: "No active video recording."
            ])
        }
        return try await withCheckedThrowingContinuation { continuation in
            videoContinuation = continuation
            output.stopRecording()
        }
    }

    private func beginVisibleTimer() {
        startedAt = Date()
        elapsedSeconds = 0
        isRecording = true
        timer?.invalidate()
        timer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in
            Task { @MainActor in
                guard let self, let startedAt = self.startedAt else { return }
                self.elapsedSeconds = max(0, Int(Date().timeIntervalSince(startedAt)))
            }
        }
    }

    private func cleanupTemporaryState(url: URL?) {
        timer?.invalidate()
        timer = nil
        isRecording = false
        activeMediaType = nil
        audioRecorder = nil
        captureSession?.stopRunning()
        captureSession = nil
        movieOutput = nil
        if let url {
            try? FileManager.default.removeItem(at: url)
        }
        currentFileURL = nil
    }
}

extension EvidenceRecorderService: AVCaptureFileOutputRecordingDelegate {
    nonisolated func fileOutput(
        _ output: AVCaptureFileOutput,
        didFinishRecordingTo outputFileURL: URL,
        from connections: [AVCaptureConnection],
        error: Error?
    ) {
        Task { @MainActor in
            let duration = max(1, Int(Date().timeIntervalSince(self.startedAt ?? Date())))
            defer { self.cleanupTemporaryState(url: outputFileURL) }

            if let error {
                self.videoContinuation?.resume(throwing: error)
                self.videoContinuation = nil
                return
            }

            do {
                let data = try Data(contentsOf: outputFileURL)
                let digest = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
                let artifact = RecordedEvidenceArtifact(
                    mediaType: "video",
                    data: data,
                    mimeType: "video/mp4",
                    durationSeconds: duration,
                    sha256Hex: digest
                )
                self.videoContinuation?.resume(returning: artifact)
            } catch {
                self.videoContinuation?.resume(throwing: error)
            }
            self.videoContinuation = nil
        }
    }
}
