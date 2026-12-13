import SwiftUI

@main
struct SafeguardApp: App {
    @StateObject private var appState = AppState()

    var body: some Scene {
        WindowGroup {
            RootContentView()
                .environmentObject(appState)
                .preferredColorScheme(.dark)
                .task {
                    await appState.start()
                }
                .onOpenURL { url in
                    Task {
                        await appState.handleIncomingURL(url)
                    }
                }
        }
    }
}

struct RootContentView: View {
    @EnvironmentObject var appState: AppState

    var body: some View {
        Group {
            if let configError = appState.configError {
                VStack(spacing: 14) {
                    Text("SAFEGUARD Configuration Needed")
                        .font(.title2.bold())
                    Text(configError)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                }
                .padding()
            } else if !appState.isAuthenticated {
                AuthView()
            } else {
                TabView {
                    SOSDashboardView()
                        .tabItem { Label("SOS", systemImage: "sos.circle.fill") }
                    ContactsView()
                        .tabItem { Label("Contacts", systemImage: "person.2.fill") }
                    EvidenceCaptureView()
                        .tabItem { Label("Evidence", systemImage: "waveform.circle.fill") }
                    GuardianAccessView()
                        .tabItem { Label("Guardians", systemImage: "shield.lefthalf.filled") }
                    AccountPrivacyView()
                        .tabItem { Label("Privacy", systemImage: "lock.shield.fill") }
                }
                .tint(.red)
            }
        }
    }
}
