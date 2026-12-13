import SwiftUI

struct ContactsView: View {
    @EnvironmentObject var appState: AppState
    @State private var name = ""
    @State private var phone = ""
    @State private var relationship = ""
    @State private var whatsappOptIn = false
    @State private var fieldError: String?

    var activeContacts: [TrustedContact] {
        appState.contacts.filter { $0.isActive }.sorted { $0.slot < $1.slot }
    }

    var body: some View {
        NavigationStack {
            List {
                Section("Active Trusted Contacts (\(activeContacts.count)/4)") {
                    if activeContacts.isEmpty {
                        Text("No active contacts yet.")
                            .foregroundStyle(.secondary)
                    } else {
                        ForEach(activeContacts) { contact in
                            HStack {
                                VStack(alignment: .leading, spacing: 3) {
                                    Text(contact.contactName).font(.headline)
                                    Text("\(contact.phoneNumber) · Slot \(contact.slot)")
                                        .font(.caption)
                                        .foregroundStyle(.secondary)
                                    Text(contact.whatsappOptIn ? "WhatsApp consent recorded" : "WhatsApp disabled")
                                        .font(.caption2)
                                        .foregroundStyle(contact.whatsappOptIn ? .green : .secondary)
                                }
                                Spacer()
                                Button("Remove", role: .destructive) {
                                    Task { await deactivate(contact) }
                                }
                                .font(.caption)
                            }
                        }
                    }
                }

                if activeContacts.count < 4 {
                    Section("Add Trusted Contact") {
                        TextField("Contact name", text: $name)
                        TextField("Phone (+919876543210)", text: $phone)
                            .keyboardType(.phonePad)
                        TextField("Relationship (optional)", text: $relationship)
                        Toggle("Explicit WhatsApp alert consent obtained", isOn: $whatsappOptIn)

                        if let fieldError {
                            Text(fieldError).font(.caption).foregroundStyle(.red)
                        }

                        Button("Add Contact") {
                            Task { await addContact() }
                        }
                        .disabled(appState.isBusy)
                    }
                }
            }
            .navigationTitle("Trusted Contacts")
            .refreshable { await appState.refreshAll() }
        }
    }

    private func addContact() async {
        fieldError = nil
        let trimmedName = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedName.isEmpty else {
            fieldError = "Contact name is required."
            return
        }

        switch PhoneValidator.validateE164(phone) {
        case .failure(let err):
            fieldError = err.localizedDescription
            return
        case .success(let normalized):
            let used = Set(activeContacts.map(\.slot))
            guard let slot = [1, 2, 3, 4].first(where: { !used.contains($0) }),
                  let service = appState.serviceOrError(),
                  let uid = appState.userId else { return }

            do {
                let rel = relationship.trimmingCharacters(in: .whitespacesAndNewlines)
                try await service.addContact(
                    ownerId: uid,
                    slot: slot,
                    name: trimmedName,
                    phone: normalized,
                    relationship: rel.isEmpty ? nil : rel,
                    whatsappOptIn: whatsappOptIn
                )
                name = ""
                phone = ""
                relationship = ""
                whatsappOptIn = false
                await appState.refreshAll()
            } catch {
                fieldError = error.localizedDescription
            }
        }
    }

    private func deactivate(_ contact: TrustedContact) async {
        guard let service = appState.serviceOrError(), let uid = appState.userId else { return }
        try? await service.deactivateContact(id: contact.id, ownerId: uid)
        await appState.refreshAll()
    }
}
