import SwiftUI

struct SOSDashboardView: View {
    @EnvironmentObject var appState: AppState
    @Environment(\.openURL) private var openURL

    @State private var safeTestMode = true
    @State private var showConfirmSOS = false
    @State private var resolutionNote = ""

    var body: some View {
        NavigationStack {
            List {
                if let msg = appState.statusMessage {
                    Section { Text(msg).foregroundStyle(.green) }
                }
                if let err = appState.errorMessage {
                    Section { Text(err).foregroundStyle(.red) }
                }

                Section("Emergency Mode & Trigger") {
                    if let active = appState.activeSession {
                        VStack(alignment: .leading, spacing: 8) {
                            Text(active.isTestMode ? "SAFE TEST SESSION ACTIVE" : "LIVE EMERGENCY SESSION ACTIVE")
                                .font(.headline)
                                .foregroundStyle(active.isTestMode ? .orange : .red)
                            Text("Started: \(active.startedAt.formatted())")
                                .font(.caption)
                                .foregroundStyle(.secondary)

                            let freshness = LocationFreshness.classify(lastLocationAt: active.lastLocationAt)
                            Text("GPS: \(freshness.label)")
                                .font(.subheadline)
                            Text("Permission: \(appState.locationCoordinator.permissionSummary)")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                            if appState.locationCoordinator.queuedPointCount > 0 {
                                Text("Offline queue: \(appState.locationCoordinator.queuedPointCount) point(s) waiting")
                                    .font(.caption)
                                    .foregroundStyle(.orange)
                            }
                            if appState.locationCoordinator.isLowPowerMode {
                                Text("Low Power Mode is enabled; background location cadence may be reduced by iOS.")
                                    .font(.caption)
                                    .foregroundStyle(.orange)
                            }
                        }

                        TextField("Resolution note (optional)", text: $resolutionNote)
                        Button("I am safe — Resolve session") {
                            Task {
                                await appState.closeSOS(status: .resolved, note: resolutionNote)
                                resolutionNote = ""
                            }
                        }
                        .tint(.green)

                        Button("Cancel false alarm", role: .destructive) {
                            Task {
                                await appState.closeSOS(status: .cancelled, note: resolutionNote)
                                resolutionNote = ""
                            }
                        }
                    } else {
                        Toggle("Safe Test Mode (no WhatsApp sent)", isOn: $safeTestMode)
                            .accessibilityHint("When enabled, SOS activation records simulated alerts without messaging contacts.")

                        Button(role: safeTestMode ? .none : .destructive) {
                            showConfirmSOS = true
                        } label: {
                            HStack {
                                Spacer()
                                Text(safeTestMode ? "START SAFE TEST SOS" : "ACTIVATE LIVE SOS")
                                    .font(.headline.bold())
                                    .padding(.vertical, 12)
                                Spacer()
                            }
                        }
                        .buttonStyle(.borderedProminent)
                        .tint(safeTestMode ? .orange : .red)
                        .disabled(appState.isBusy)
                        .confirmationDialog(
                            safeTestMode ? "Confirm Safe Test SOS?" : "Confirm LIVE Emergency SOS?",
                            isPresented: $showConfirmSOS,
                            titleVisibility: .visible
                        ) {
                            Button(safeTestMode ? "Start Safe Test" : "Start Live SOS", role: safeTestMode ? .none : .destructive) {
                                Task { await appState.activateSOS(isTestMode: safeTestMode) }
                            }
                            Button("Cancel", role: .cancel) {}
                        } message: {
                            Text(safeTestMode
                                ? "Creates a test session and simulated notification records without calling Meta."
                                : "Creates a live session, starts best-effort GPS updates, and notifies WhatsApp opted-in contacts if configured.")
                        }
                    }
                }

                Section("Emergency Services Fallback") {
                    Button(role: .destructive) {
                        if let url = URL(string: "tel://112") { openURL(url) }
                    } label: {
                        Label("Call India 112 Now", systemImage: "phone.fill")
                    }
                    Text("iOS background location is best-effort only and stops if the app is force-quit or the battery dies.")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }

                if !appState.notificationLogs.isEmpty {
                    Section("Notification Status") {
                        ForEach(appState.notificationLogs) { log in
                            VStack(alignment: .leading, spacing: 2) {
                                Text(log.status.uppercased()).font(.subheadline.bold())
                                if let err = log.errorMessage {
                                    Text(err).font(.caption).foregroundStyle(.red)
                                }
                            }
                        }
                    }
                }
            }
            .navigationTitle("SAFEGUARD SOS")
            .refreshable { await appState.refreshAll() }
        }
    }
}
