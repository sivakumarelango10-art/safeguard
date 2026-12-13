import XCTest
@testable import SafeguardCore

final class SafeguardCoreTests: XCTestCase {
    func testPhoneNormalizationAndValidation() {
        XCTAssertEqual(PhoneValidator.normalize(" +91 (987) 654-3210 "), "+919876543210")
        XCTAssertEqual(try PhoneValidator.validateE164("+91 98765-43210").get(), "+919876543210")
        XCTAssertEqual(PhoneValidator.validateE164("9876543210"), .failure(.missingPlus))
        XCTAssertEqual(PhoneValidator.validateE164("+0987654321"), .failure(.leadingZeroCountryCode))
        XCTAssertEqual(PhoneValidator.validateE164("+12345"), .failure(.invalidLength))
    }

    func testLocationFreshnessClassification() {
        let now = Date(timeIntervalSince1970: 1_700_000_000)
        XCTAssertEqual(LocationFreshness.classify(lastLocationAt: nil, now: now).tier, .none)
        XCTAssertEqual(
            LocationFreshness.classify(lastLocationAt: now.addingTimeInterval(-10), now: now).tier,
            .fresh
        )
        XCTAssertEqual(
            LocationFreshness.classify(lastLocationAt: now.addingTimeInterval(-60), now: now).tier,
            .aging
        )
        XCTAssertEqual(
            LocationFreshness.classify(lastLocationAt: now.addingTimeInterval(-180), now: now).tier,
            .stale
        )
    }

    func testOfflineQueueCapsAndRemovesFirstPoints() {
        let tempURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("safeguard-queue-\(UUID().uuidString).json")
        defer { try? FileManager.default.removeItem(at: tempURL) }

        let queue = OfflineLocationQueue(fileURL: tempURL, maxPoints: 3)
        let sid = UUID()
        for idx in 1...5 {
            queue.enqueue(LocationPointPayload(sessionId: sid, latitude: Double(idx), longitude: 77.6, accuracyM: 5))
        }

        let all = queue.all()
        XCTAssertEqual(all.count, 3)
        XCTAssertEqual(all.first?.latitude, 3)

        queue.removeFirst(2)
        XCTAssertEqual(queue.all().count, 1)
        XCTAssertEqual(queue.all().first?.latitude, 5)
    }
}
