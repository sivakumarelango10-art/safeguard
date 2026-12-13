import Foundation

public enum FreshnessTier: String, Equatable, Sendable {
    case fresh
    case aging
    case stale
    case none
}

public struct LocationFreshness: Equatable, Sendable {
    public let tier: FreshnessTier
    public let label: String
    public let ageSeconds: Int?

    public static func classify(lastLocationAt: Date?, now: Date = Date()) -> LocationFreshness {
        guard let lastLocationAt else {
            return LocationFreshness(tier: .none, label: "No GPS fix captured yet", ageSeconds: nil)
        }
        let age = max(0, Int(now.timeIntervalSince(lastLocationAt)))
        if age < 30 {
            return LocationFreshness(tier: .fresh, label: "Fresh (\(age)s ago)", ageSeconds: age)
        }
        if age <= 120 {
            return LocationFreshness(tier: .aging, label: "Aging (\(age)s ago)", ageSeconds: age)
        }
        let minutes = age / 60
        return LocationFreshness(tier: .stale, label: "Stale (\(minutes)m \(age % 60)s ago)", ageSeconds: age)
    }
}
