import Foundation

enum AppConfig {
    static var emergencyNumber: String {
        let raw = Bundle.main.object(forInfoDictionaryKey: "SAFEGUARD_EMERGENCY_NUMBER") as? String
        let trimmed = raw?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return trimmed.isEmpty ? "112" : trimmed
    }

    static var emergencyCallURL: URL? {
        URL(string: "tel://\(emergencyNumber)")
    }

    static let contactSlots = [1, 2, 3, 4]
    static let retentionOptions = [7, 30, 90]
    static let deleteConfirmationPhrase = "DELETE MY SAFEGUARD ACCOUNT"

    static let relationshipPresets = [
        "Brother",
        "Sister",
        "Mother",
        "Father",
        "Spouse / Partner",
        "Friend",
        "Colleague",
        "Neighbour",
    ]
}
