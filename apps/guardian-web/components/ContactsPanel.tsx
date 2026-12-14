"use client";

import { useState } from "react";
import type { FormEvent } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { CONTACT_SLOTS } from "../lib/config";
import {
  CONTACT_RELATIONSHIP_PRESETS,
  RELATIONSHIP_OTHER_VALUE,
  normalizePhoneInput,
  resolveRelationshipSelection,
  resolveSubmittedRelationship,
  validateContactInput,
  type ContactFieldErrors,
} from "../lib/phone";
import { isAuthSessionError } from "../lib/sos";
import type { Contact } from "../lib/types";

interface ContactsPanelProps {
  supabase: SupabaseClient;
  userId: string;
  contacts: Contact[];
  onRefresh: () => Promise<void>;
  onAuthExpired: () => void;
  onStatusMessage: (msg: string) => void;
  onErrorMessage: (err: string) => void;
}

interface RelationshipPickerProps {
  idPrefix: string;
  preset: string;
  custom: string;
  error?: string;
  disabled?: boolean;
  onChangePreset: (nextPreset: string) => void;
  onChangeCustom: (nextCustom: string) => void;
}

function RelationshipPicker({
  idPrefix,
  preset,
  custom,
  error,
  disabled,
  onChangePreset,
  onChangeCustom,
}: RelationshipPickerProps) {
  return (
    <div className="stack-sm">
      <label className="label" htmlFor={`${idPrefix}-select`} style={{ marginBottom: 0 }}>
        Relationship (select or customize)
      </label>

      <div className="chip-group" role="radiogroup" aria-label="Quick relationship selection">
        {CONTACT_RELATIONSHIP_PRESETS.map((option) => {
          const selected = preset === option;
          return (
            <button
              key={option}
              type="button"
              role="radio"
              aria-checked={selected}
              disabled={disabled}
              className={`chip ${selected ? "selected" : ""}`}
              onClick={() => onChangePreset(selected ? "" : option)}
            >
              {option}
            </button>
          );
        })}
        <button
          type="button"
          role="radio"
          aria-checked={preset === RELATIONSHIP_OTHER_VALUE}
          disabled={disabled}
          className={`chip ${preset === RELATIONSHIP_OTHER_VALUE ? "selected" : ""}`}
          onClick={() => onChangePreset(preset === RELATIONSHIP_OTHER_VALUE ? "" : RELATIONSHIP_OTHER_VALUE)}
        >
          Other
        </button>
      </div>

      <select
        id={`${idPrefix}-select`}
        className={`field ${error ? "invalid" : ""}`}
        disabled={disabled}
        value={preset}
        onChange={(e) => onChangePreset(e.target.value)}
      >
        <option value="">None selected (optional)</option>
        {CONTACT_RELATIONSHIP_PRESETS.map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
        <option value={RELATIONSHIP_OTHER_VALUE}>Other (custom)</option>
      </select>

      {preset === RELATIONSHIP_OTHER_VALUE && (
        <input
          id={`${idPrefix}-custom`}
          className={`field ${error ? "invalid" : ""}`}
          disabled={disabled}
          value={custom}
          maxLength={60}
          onChange={(e) => onChangeCustom(e.target.value)}
          placeholder="Specify relationship (e.g. Cousin, Roommate)"
        />
      )}

      {error && <div className="field-error">{error}</div>}
    </div>
  );
}

export function ContactsPanel({
  supabase,
  userId,
  contacts,
  onRefresh,
  onAuthExpired,
  onStatusMessage,
  onErrorMessage,
}: ContactsPanelProps) {
  const activeContacts = contacts.filter((c) => c.is_active).sort((a, b) => a.slot - b.slot);
  const inactiveContacts = contacts.filter((c) => !c.is_active);

  const [contactName, setContactName] = useState("");
  const [phone, setPhone] = useState("");
  const [relPreset, setRelPreset] = useState("");
  const [relCustom, setRelCustom] = useState("");
  const [whatsappOptIn, setWhatsappOptIn] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<ContactFieldErrors>({});
  const [inactiveMatch, setInactiveMatch] = useState<Contact | null>(null);
  const [busy, setBusy] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editPhone, setEditPhone] = useState("");
  const [editRelPreset, setEditRelPreset] = useState("");
  const [editRelCustom, setEditRelCustom] = useState("");
  const [editOptIn, setEditOptIn] = useState(false);
  const [editErrors, setEditErrors] = useState<ContactFieldErrors>({});
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const normalizedAddPreview = normalizePhoneInput(phone);

  function startEdit(contact: Contact) {
    const resolved = resolveRelationshipSelection(contact.relationship);
    setEditingId(contact.id);
    setEditName(contact.contact_name);
    setEditPhone(contact.phone_number);
    setEditRelPreset(resolved.preset);
    setEditRelCustom(resolved.custom);
    setEditOptIn(contact.whatsapp_opt_in);
    setEditErrors({});
    onErrorMessage("");
  }

  function cancelEdit() {
    setEditingId(null);
    setEditErrors({});
  }

  async function handleAddContact(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    onErrorMessage("");
    onStatusMessage("");
    setInactiveMatch(null);

    const validated = validateContactInput({
      contactName,
      phone,
      relationship: resolveSubmittedRelationship(relPreset, relCustom),
    });
    if (!validated.ok) {
      setFieldErrors(validated.errors);
      return;
    }
    setFieldErrors({});

    const usedSlots = new Set(activeContacts.map((c) => c.slot));
    const slot = CONTACT_SLOTS.find((candidate) => !usedSlots.has(candidate));
    if (!slot) {
      onErrorMessage(`You already have ${CONTACT_SLOTS.length} active trusted contacts. Deactivate one before adding another.`);
      return;
    }

    const existingSamePhone = contacts.find((c) => c.phone_number === validated.normalized.phone);
    if (existingSamePhone) {
      if (existingSamePhone.is_active) {
        setFieldErrors({ phone: "This phone number is already saved as an active trusted contact." });
      } else {
        setInactiveMatch(existingSamePhone);
        setFieldErrors({
          phone: "This phone number exists in deactivated contacts. Reactivate it below instead of duplicating.",
        });
      }
      return;
    }

    setBusy(true);
    const { error } = await supabase.from("trusted_contacts").insert({
      owner_id: userId,
      slot,
      contact_name: validated.normalized.contactName,
      phone_number: validated.normalized.phone,
      relationship: validated.normalized.relationship,
      whatsapp_opt_in: whatsappOptIn,
      is_active: true,
    });

    if (error) {
      if (isAuthSessionError(error)) {
        onAuthExpired();
      } else if (error.code === "23505") {
        setFieldErrors({ phone: "Duplicate phone number or slot conflict. Refresh and try again." });
      } else {
        onErrorMessage(error.message);
      }
    } else {
      setContactName("");
      setPhone("");
      setRelPreset("");
      setRelCustom("");
      setWhatsappOptIn(false);
      setFieldErrors({});
      onStatusMessage(`Trusted contact saved to slot ${slot}.`);
      await onRefresh();
    }
    setBusy(false);
  }

  async function handleSaveEdit(event: FormEvent<HTMLFormElement>, contact: Contact) {
    event.preventDefault();
    onErrorMessage("");
    onStatusMessage("");

    const validated = validateContactInput({
      contactName: editName,
      phone: editPhone,
      relationship: resolveSubmittedRelationship(editRelPreset, editRelCustom),
    });
    if (!validated.ok) {
      setEditErrors(validated.errors);
      return;
    }

    const duplicate = contacts.find(
      (c) => c.id !== contact.id && c.phone_number === validated.normalized.phone,
    );
    if (duplicate) {
      setEditErrors({ phone: "Another contact already uses this phone number." });
      return;
    }
    setEditErrors({});

    setBusy(true);
    const { error } = await supabase
      .from("trusted_contacts")
      .update({
        contact_name: validated.normalized.contactName,
        phone_number: validated.normalized.phone,
        relationship: validated.normalized.relationship,
        whatsapp_opt_in: editOptIn,
      })
      .eq("id", contact.id)
      .eq("owner_id", userId);

    if (error) {
      if (isAuthSessionError(error)) onAuthExpired();
      else onErrorMessage(error.message);
    } else {
      setEditingId(null);
      onStatusMessage("Trusted contact updated.");
      await onRefresh();
    }
    setBusy(false);
  }

  async function deactivateContact(contact: Contact) {
    setBusy(true);
    onErrorMessage("");
    onStatusMessage("");

    const { error } = await supabase
      .from("trusted_contacts")
      .update({ is_active: false })
      .eq("id", contact.id)
      .eq("owner_id", userId);

    if (error) {
      if (isAuthSessionError(error)) onAuthExpired();
      else onErrorMessage(error.message);
    } else {
      if (editingId === contact.id) setEditingId(null);
      onStatusMessage(`${contact.contact_name} deactivated. Slot ${contact.slot} is now open.`);
      await onRefresh();
    }
    setBusy(false);
  }

  async function reactivateContact(contact: Contact) {
    const usedSlots = new Set(activeContacts.map((c) => c.slot));
    const slot = CONTACT_SLOTS.find((candidate) => !usedSlots.has(candidate));
    if (!slot) {
      onErrorMessage(`All ${CONTACT_SLOTS.length} active slots are occupied. Deactivate a contact first.`);
      return;
    }

    setBusy(true);
    onErrorMessage("");
    onStatusMessage("");
    setInactiveMatch(null);

    const { error } = await supabase
      .from("trusted_contacts")
      .update({ is_active: true, slot })
      .eq("id", contact.id)
      .eq("owner_id", userId);

    if (error) {
      if (isAuthSessionError(error)) onAuthExpired();
      else onErrorMessage(error.message);
    } else {
      onStatusMessage(`${contact.contact_name} reactivated in slot ${slot}.`);
      await onRefresh();
    }
    setBusy(false);
  }

  async function deleteContactPermanently(contact: Contact) {
    setBusy(true);
    onErrorMessage("");
    onStatusMessage("");

    const { error } = await supabase
      .from("trusted_contacts")
      .delete()
      .eq("id", contact.id)
      .eq("owner_id", userId);

    if (error) {
      if (isAuthSessionError(error)) onAuthExpired();
      else onErrorMessage(error.message);
    } else {
      setConfirmDeleteId(null);
      onStatusMessage(`${contact.contact_name} permanently deleted.`);
      await onRefresh();
    }
    setBusy(false);
  }

  return (
    <section className="panel stack" aria-labelledby="contacts-heading">
      <div className="row between">
        <div>
          <div className="eyebrow">Trusted circle</div>
          <h2 id="contacts-heading" style={{ margin: "4px 0 0", fontSize: 20 }}>
            Trusted contacts
          </h2>
        </div>
        <span className="pill">{activeContacts.length}/{CONTACT_SLOTS.length} active</span>
      </div>

      {activeContacts.length === 0 && (
        <div className="subpanel muted" style={{ fontSize: 13 }}>
          No active contacts yet. Add up to four contacts below (WhatsApp alerts require explicit consent).
        </div>
      )}

      {activeContacts.map((contact) => (
        <div className="contact" key={contact.id}>
          {editingId === contact.id ? (
            <form className="stack confirm-drawer" style={{ width: "100%" }} onSubmit={(e) => handleSaveEdit(e, contact)} noValidate>
              <div>
                <label className="label" htmlFor={`edit-name-${contact.id}`}>
                  Contact name
                </label>
                <input
                  id={`edit-name-${contact.id}`}
                  className={`field ${editErrors.contactName ? "invalid" : ""}`}
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                />
                {editErrors.contactName && <div className="field-error">{editErrors.contactName}</div>}
              </div>

              <div>
                <label className="label" htmlFor={`edit-phone-${contact.id}`}>
                  WhatsApp phone (E.164)
                </label>
                <input
                  id={`edit-phone-${contact.id}`}
                  className={`field ${editErrors.phone ? "invalid" : ""}`}
                  inputMode="tel"
                  value={editPhone}
                  onChange={(e) => setEditPhone(e.target.value)}
                />
                {editErrors.phone && <div className="field-error">{editErrors.phone}</div>}
              </div>

              <RelationshipPicker
                idPrefix={`edit-rel-${contact.id}`}
                preset={editRelPreset}
                custom={editRelCustom}
                error={editErrors.relationship}
                disabled={busy}
                onChangePreset={setEditRelPreset}
                onChangeCustom={setEditRelCustom}
              />

              <label className="row" style={{ alignItems: "flex-start", fontSize: 12, color: "#cbd5e1" }}>
                <input
                  type="checkbox"
                  checked={editOptIn}
                  onChange={(e) => setEditOptIn(e.target.checked)}
                />
                <span>Explicit WhatsApp alert opt-in confirmed by this contact.</span>
              </label>

              <div className="row">
                <button className="button sm" type="submit" disabled={busy}>
                  Save changes
                </button>
                <button className="button secondary sm" type="button" onClick={cancelEdit} disabled={busy}>
                  Cancel
                </button>
              </div>
            </form>
          ) : (
            <>
              <div style={{ minWidth: 0, flex: "1 1 200px" }}>
                <div className="row" style={{ gap: 7 }}>
                  <strong>{contact.contact_name}</strong>
                  {contact.relationship && (
                    <span className="pill" style={{ padding: "2px 8px", fontSize: 11 }}>
                      {contact.relationship}
                    </span>
                  )}
                  <span className="pill" style={{ padding: "2px 8px", fontSize: 11 }}>
                    Slot {contact.slot}
                  </span>
                </div>
                <div className="mono muted" style={{ marginTop: 4 }}>
                  {contact.phone_number}
                </div>
                <div className="muted" style={{ fontSize: 11, marginTop: 3 }}>
                  {contact.whatsapp_opt_in
                    ? `WhatsApp consent recorded${contact.whatsapp_opt_in_at ? ` (${new Date(contact.whatsapp_opt_in_at).toLocaleDateString()})` : ""}`
                    : "WhatsApp consent not enabled"}
                </div>
              </div>
              <div className="row">
                <button className="button secondary sm" type="button" disabled={busy} onClick={() => startEdit(contact)}>
                  Edit
                </button>
                <button
                  className="button secondary sm"
                  type="button"
                  disabled={busy}
                  onClick={() => void deactivateContact(contact)}
                >
                  Deactivate
                </button>
              </div>
            </>
          )}
        </div>
      ))}

      {activeContacts.length < CONTACT_SLOTS.length && (
        <form className="stack subpanel" onSubmit={handleAddContact} noValidate>
          <strong style={{ fontSize: 14 }}>Add trusted contact</strong>
          <div>
            <label className="label" htmlFor="add-contact-name">
              Contact name
            </label>
            <input
              id="add-contact-name"
              className={`field ${fieldErrors.contactName ? "invalid" : ""}`}
              required
              value={contactName}
              onChange={(e) => setContactName(e.target.value)}
              placeholder="Name"
            />
            {fieldErrors.contactName && <div className="field-error">{fieldErrors.contactName}</div>}
          </div>

          <div>
            <label className="label" htmlFor="add-contact-phone">
              Phone number (E.164, e.g. +919876543210)
            </label>
            <input
              id="add-contact-phone"
              className={`field ${fieldErrors.phone ? "invalid" : ""}`}
              required
              inputMode="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="+91 98765 43210"
            />
            {normalizedAddPreview && normalizedAddPreview !== phone.trim() && (
              <div className="muted" style={{ fontSize: 11, marginTop: 4 }}>
                Saves as <span className="mono">{normalizedAddPreview}</span>
              </div>
            )}
            {fieldErrors.phone && <div className="field-error">{fieldErrors.phone}</div>}
            {inactiveMatch && (
              <div className="row" style={{ marginTop: 8 }}>
                <button
                  className="button sm"
                  type="button"
                  disabled={busy}
                  onClick={() => void reactivateContact(inactiveMatch)}
                >
                  Reactivate {inactiveMatch.contact_name}
                </button>
              </div>
            )}
          </div>

          <RelationshipPicker
            idPrefix="add-contact-rel"
            preset={relPreset}
            custom={relCustom}
            error={fieldErrors.relationship}
            disabled={busy}
            onChangePreset={setRelPreset}
            onChangeCustom={setRelCustom}
          />

          <label className="row" style={{ alignItems: "flex-start", fontSize: 12, color: "#cbd5e1" }}>
            <input
              type="checkbox"
              checked={whatsappOptIn}
              onChange={(e) => setWhatsappOptIn(e.target.checked)}
            />
            <span>Explicitly agreed to receive SOS WhatsApp alerts at this number.</span>
          </label>

          <button className="button full" type="submit" disabled={busy}>
            {busy ? "Saving contact..." : "Add trusted contact"}
          </button>
        </form>
      )}

      {inactiveContacts.length > 0 && (
        <details className="subpanel">
          <summary style={{ cursor: "pointer", fontSize: 13, fontWeight: 700 }}>
            Deactivated contacts ({inactiveContacts.length})
          </summary>
          <div className="stack-sm" style={{ marginTop: 10 }}>
            {inactiveContacts.map((contact) => (
              <div className="contact" key={contact.id}>
                <div>
                  <strong>{contact.contact_name}</strong>
                  {contact.relationship && (
                    <span className="muted" style={{ fontSize: 12 }}> · {contact.relationship}</span>
                  )}
                  <div className="mono muted">{contact.phone_number}</div>
                </div>
                {confirmDeleteId === contact.id ? (
                  <div className="row confirm-drawer">
                    <button
                      className="button danger sm"
                      type="button"
                      disabled={busy}
                      onClick={() => void deleteContactPermanently(contact)}
                    >
                      Confirm delete
                    </button>
                    <button
                      className="button secondary sm"
                      type="button"
                      disabled={busy}
                      onClick={() => setConfirmDeleteId(null)}
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <div className="row">
                    <button
                      className="button secondary sm"
                      type="button"
                      disabled={busy || activeContacts.length >= CONTACT_SLOTS.length}
                      onClick={() => void reactivateContact(contact)}
                    >
                      Reactivate
                    </button>
                    <button
                      className="button danger sm"
                      type="button"
                      disabled={busy}
                      onClick={() => setConfirmDeleteId(contact.id)}
                    >
                      Delete
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </details>
      )}
    </section>
  );
}
