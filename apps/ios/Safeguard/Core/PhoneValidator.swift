import Foundation

public enum PhoneValidationError: Error, LocalizedError, Equatable, Sendable {
    case empty
    case missingPlus
    case invalidCharacters
    case leadingZeroCountryCode
    case invalidLength

    public var errorDescription: String? {
        switch self {
        case .empty:
            return "Phone number is required."
        case .missingPlus:
            return "Include country code starting with + (for example, +919876543210)."
        case .invalidCharacters:
            return "Use only + and digits (spaces, dashes, and parentheses are removed automatically)."
        case .leadingZeroCountryCode:
            return "Country code after + cannot start with 0."
        case .invalidLength:
            return "Enter 8 to 15 digits after + in E.164 format."
        }
    }
}

public enum PhoneValidator {
    public static func normalize(_ raw: String) -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        let scalars = trimmed.unicodeScalars.filter { scalar in
            !CharacterSet(charactersIn: " -().").contains(scalar)
        }
        return String(String.UnicodeScalarView(scalars))
    }

    public static func validateE164(_ raw: String) -> Result<String, PhoneValidationError> {
        let normalized = normalize(raw)
        guard !normalized.isEmpty else { return .failure(.empty) }
        guard normalized.hasPrefix("+") else { return .failure(.missingPlus) }

        let digits = String(normalized.dropFirst())
        guard !digits.isEmpty, digits.allSatisfy({ $0.isASCII && $0.isNumber }) else {
            return .failure(.invalidCharacters)
        }
        guard !digits.hasPrefix("0") else {
            return .failure(.leadingZeroCountryCode)
        }
        guard digits.count >= 8 && digits.count <= 15 else {
            return .failure(.invalidLength)
        }
        return .success(normalized)
    }
}
