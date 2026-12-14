import SwiftUI

struct GuardianAccessView: View {
    @EnvironmentObject var appState: AppState
    @State private var inviteEmail = ""
    @State private var label = ""
    @State private var scopeLive = true
    @State private var scopeHistory = false
    @State private var scopeEvidence = false
    @State private var manualToken = ""

    var body: some View {
        NavigationStack {
            List {
                Section("Invite Trusted Guardian") {
                    TextField("Guardian email", text: $inviteEmail)
                        .keyboardType(.emailAddress)
                        .textInputAutocapitalization(.never)
                    TextField("Label (e.g. Sister)", text: $label)
                    Toggle("Live location coordinates", isOn: $scopeLive)
                    Toggle("Location history trail", isOn: $scopeHistory)
                    Toggle("Recorded evidence", isOn: $scopeEvidence)

                    Button("Send Guardian Invitation") {
                        Task { await createInvite() }
                    }
                    .disabled(inviteEmail.isEmpty || label.isEmpty)
                }

                Section("Incoming Invitations (\(appState.incomingInvitations.count))") {
                    ForEach(appState.incomingInvitations) { inv in
                        VStack(alignment: .leading, spacing: 6) {
                            Text("\(inv.ownerName) invited you as \(inv.guardianLabel)").font(.headline)
                            HStack {
                                Button("Accept") {
                                    Task {
                                        do {
                                            try await appState.serviceOrError()?.acceptGuardianInvitation(invitationId: inv.id, token: nil)
                                            await appState.refreshAll()
                                        } catch {
                                            appState.errorMessage = error.localizedDescription
                                        }
                                    }
                                }
                                .buttonStyle(.borderedProminent)
                                Button("Decline", role: .destructive) {
                                    Task {
                                        do {
                                            try await appState.serviceOrError()?.declineGuardianInvitation(invitationId: inv.id)
                                            await appState.refreshAll()
                                        } catch {
                                            appState.errorMessage = error.localizedDescription
                                        }
                                    }
                                }
                            }
                        }
                    }

                    HStack {
                        TextField("Paste invite token", text: $manualToken)
                        Button("Accept") {
                            Task {
                                do {
                                    try await appState.serviceOrError()?.acceptGuardianInvitation(invitationId: nil, token: manualToken)
                                    manualToken = ""
                                    await appState.refreshAll()
                                } catch {
                                    appState.errorMessage = error.localizedDescription
                                }
                            }
                        }
                        .disabled(manualToken.trimmingCharacters(in: .whitespaces).isEmpty)
                    }
                }

                Section("Shared With Me (\(appState.sharedData.count))") {
                    ForEach(appState.sharedData) { grant in
                        VStack(alignment: .leading, spacing: 4) {
                            HStack {
                                Text(grant.ownerName).font(.headline)
                                Spacer()
                                Button("Revoke", role: .destructive) {
                                    Task {
                                        do {
                                            try await appState.serviceOrError()?.revokeGuardianGrant(grantId: grant.grantId)
                                            await appState.refreshAll()
                                        } catch {
                                            appState.errorMessage = error.localizedDescription
                                        }
                                    }
                                }
                                .font(.caption)
                            }
                            ForEach(grant.sessions) { s in
                                Text("\(s.status.rawValue.uppercased()) · \(s.startedAt.formatted())")
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                            }
                        }
                    }
                }

                Section("Active Grants I Issued (\(appState.outgoingGrants.count))") {
                    ForEach(appState.outgoingGrants) { grant in
                        HStack {
                            VStack(alignment: .leading) {
                                Text(grant.guardianLabel).font(.headline)
                                Text(grant.guardianEmail).font(.caption).foregroundStyle(.secondary)
                            }
                            Spacer()
                            Button("Revoke", role: .destructive) {
                                Task {
                                    do {
                                        try await appState.serviceOrError()?.revokeGuardianGrant(grantId: grant.id)
                                        await appState.refreshAll()
                                    } catch {
                                        appState.errorMessage = error.localizedDescription
                                    }
                                }
                            }
                            .font(.caption)
                        }
                    }
                }
            }
            .navigationTitle("Guardian Access")
            .refreshable { await appState.refreshAll() }
            .onAppear {
                if let token = appState.pendingInviteToken, manualToken.isEmpty {
                    manualToken = token
                }
            }
        }
    }

    private func createInvite() async {
        guard let svc = appState.serviceOrError() else { return }
        do {
            let created = try await svc.createGuardianInvitation(
                email: inviteEmail,
                label: label,
                sessions: true,
                liveLocation: scopeLive,
                history: scopeHistory,
                evidence: scopeEvidence
            )
            appState.statusMessage = "Invitation created for \(created.invitedEmail). Token: \(created.inviteToken)"
            inviteEmail = ""
            label = ""
            await appState.refreshAll()
        } catch {
            appState.errorMessage = error.localizedDescription
        }
    }
}
