import SwiftUI

struct AuthView: View {
    @EnvironmentObject var appState: AppState
    @Environment(\.openURL) private var openURL
    @State private var email = ""

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Text("SAFEGUARD")
                        .font(.largeTitle.bold())
                    Text("Sign in with your email magic link to manage trusted contacts, activate emergency SOS, record consent-based evidence, and configure guardian access.")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                }

                if appState.pendingInviteToken != nil {
                    Section {
                        Text("You opened a guardian invitation link. Sign in with the invited email address to review and accept or decline.")
                            .font(.footnote)
                            .foregroundStyle(.orange)
                    }
                }

                Section("Sign in") {
                    TextField("Email address", text: $email)
                        .textContentType(.emailAddress)
                        .keyboardType(.emailAddress)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .accessibilityLabel("Email address")

                    Button {
                        Task { await appState.sendMagicLink(email: email) }
                    } label: {
                        Text(appState.isBusy ? "Sending..." : "Send secure sign-in link")
                            .frame(maxWidth: .infinity)
                    }
                    .disabled(appState.isBusy || email.trimmingCharacters(in: .whitespaces).isEmpty)
                }

                if let msg = appState.statusMessage {
                    Section { Text(msg).foregroundStyle(.green) }
                }
                if let err = appState.errorMessage {
                    Section { Text(err).foregroundStyle(.red) }
                }

                Section("Immediate Danger") {
                    Button(role: .destructive) {
                        if let url = AppConfig.emergencyCallURL { openURL(url) }
                    } label: {
                        Label("Call emergency number \(AppConfig.emergencyNumber)", systemImage: "phone.fill")
                    }
                    .accessibilityHint("Opens the iPhone dialer to call \(AppConfig.emergencyNumber). Never dialed automatically.")
                    Text("SAFEGUARD is not an emergency-response service.")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }
            .navigationTitle("Personal Safety")
        }
    }
}
