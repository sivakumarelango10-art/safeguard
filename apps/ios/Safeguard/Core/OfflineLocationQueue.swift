import Foundation

/// Bounded, disk-persisted FIFO queue for GPS points captured offline.
public final class OfflineLocationQueue: @unchecked Sendable {
    private let fileURL: URL
    private let maxPoints: Int
    private let lock = NSLock()
    private let encoder: JSONEncoder
    private let decoder: JSONDecoder

    public init(fileURL: URL, maxPoints: Int = 200) {
        self.fileURL = fileURL
        self.maxPoints = max(1, maxPoints)
        let enc = JSONEncoder()
        enc.dateEncodingStrategy = .iso8601
        self.encoder = enc
        let dec = JSONDecoder()
        dec.dateDecodingStrategy = .iso8601
        self.decoder = dec
    }

    public func all() -> [LocationPointPayload] {
        lock.lock()
        defer { lock.unlock() }
        return loadLocked()
    }

    public func enqueue(_ point: LocationPointPayload) {
        lock.lock()
        defer { lock.unlock() }
        var items = loadLocked()
        items.append(point)
        if items.count > maxPoints {
            items = Array(items.suffix(maxPoints))
        }
        saveLocked(items)
    }

    public func removeFirst(_ count: Int) {
        lock.lock()
        defer { lock.unlock() }
        var items = loadLocked()
        guard count > 0, !items.isEmpty else { return }
        items.removeFirst(min(count, items.count))
        saveLocked(items)
    }

    public func clear() {
        lock.lock()
        defer { lock.unlock() }
        try? FileManager.default.removeItem(at: fileURL)
    }

    private func loadLocked() -> [LocationPointPayload] {
        guard let data = try? Data(contentsOf: fileURL) else { return [] }
        return (try? decoder.decode([LocationPointPayload].self, from: data)) ?? []
    }

    private func saveLocked(_ items: [LocationPointPayload]) {
        guard let data = try? encoder.encode(items) else { return }
        try? FileManager.default.createDirectory(at: fileURL.deletingLastPathComponent(), withIntermediateDirectories: true)
        #if os(iOS)
        try? data.write(to: fileURL, options: [.atomic, .completeFileProtectionUnlessOpen])
        #else
        try? data.write(to: fileURL, options: [.atomic])
        #endif
    }
}
