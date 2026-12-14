import SwiftUI

struct AccountPrivacyView: View {
    @EnvironmentObject var appState: AppState
    @State private var displayName = ""
    @State private var deletePhrase = ""
    @State private var exportedJSON: String?

    private let requiredPhrase = AppConfig.deleteConfirmationPhrase

    var body: some View {
        NavigationStack {
            Form {
                Section("Account") {
                    Text(appState.userEmail)
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                    TextField("Display name", text: $displayName)
                    Button("Save display name") {
                        Task {
                            guard let svc = appState.serviceOrError(), let uid = appState.userId else { return }
                            do {
                                try await svc.updateProfileName(userId: uid, fullName: displayName)
                                appState.statusMessage = "Display name updated."
                                await appState.refreshAll()
                            } catch {
                                appState.errorMessage = error.localizedDescription
                            }
                        }
                    }
                }

                Section("Data Export") {
                    Button("Export my SAFEGUARD data (JSON)") {
                        Task {
                            guard let svc = appState.serviceOrError() else { return }
                            do {
                                let data = try await svc.exportMyDataJSON()
                                if let str = String(data: data, encoding: .utf8) {
                                    exportedJSON = str
                                }
                            } catch {
                                appState.errorMessage = error.localizedDescription
                            }
                        }
                    }
                    if let exportedJSON {
                        ShareLink(item: exportedJSON) {
                            Label("Share / Save Exported JSON", systemImage: "square.and.arrow.up")
                        }
                    }
                }

                Section("Session") {
                    Button("Sign out") {
                        Task { await appState.signOut() }
                    }
                }

                Section("Danger Zone") {
                    TextField("Type \(requiredPhrase)", text: $deletePhrase)
                        .textInputAutocapitalization(.characters)
                    Button("Delete Account Permanently", role: .destructive) {
                        Task {
                            guard let svc = appState.serviceOrError() else { return }
                            do {
                                try await svc.deleteAccount(confirmationPhrase: deletePhrase)
                                await appState.signOut()
                            } catch {
                                appState.errorMessage = error.localizedDescription
                            }
                        }
                    }
                    .disabled(appState.activeSession != nil || deletePhrase != requiredPhrase)
                }
            }
            .navigationTitle("Account & Privacy")
            .onAppear {
                if displayName.isEmpty {
                    displayName = appState.profile?.fullName ?? ""
                }
            }
        }
    }
}
