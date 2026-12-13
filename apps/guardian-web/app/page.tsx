"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import type { Session, User } from "@supabase/supabase-js";
import { getSupabaseBrowserClient } from "../lib/supabase";

type Contact = {
  id: string;
  slot: number;
  contact_name: string;
  phone_number: string;
  relationship: string | null;
  whatsapp_opt_in: boolean;
  is_active: boolean;
};

type EmergencySession = {
  id: string;
  status: "active" | "resolved" | "cancelled";
  started_at: string;
  last_latitude: number | null;
  last_longitude: number | null;
  last_accuracy_m: number | null;
};

export default function GuardianPage() {
  const [user, setUser] = useState<User | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [events, setEvents] = useState<EmergencySession[]>([]);
  const [email, setEmail] = useState("");
  const [contactName, setContactName] = useState("");
  const [phone, setPhone] = useState("");
  const [relationship, setRelationship] = useState("");
  const [whatsappOptIn, setWhatsappOptIn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const watchId = useRef<number | null>(null);
  const activeSessionId = useRef<string | null>(null);
  const supabase = getSupabaseBrowserClient();

  const stopLocationWatch = useCallback(() => {
    if (watchId.current !== null && typeof navigator !== "undefined" && navigator.geolocation) {
      navigator.geolocation.clearWatch(watchId.current);
      watchId.current = null;
    }
  }, []);

  const loadData = useCallback(async () => {
    const { data: auth } = await supabase.auth.getSession();
    setSession(auth.session);
    setUser(auth.session?.user ?? null);
    if (!auth.session) return;

    const [{ data: contactRows, error: contactError }, { data: eventRows, error: eventError }] =
      await Promise.all([
        supabase.from("trusted_contacts").select("*").eq("is_active", true).order("slot"),
        supabase.from("emergency_sessions").select("id,status,started_at,last_latitude,last_longitude,last_accuracy_m").order("started_at", { ascending: false }).limit(8),
      ]);

    if (contactError) setError(contactError.message);
    else setContacts((contactRows ?? []) as Contact[]);
    if (eventError) setError(eventError.message);
    else setEvents((eventRows ?? []) as EmergencySession[]);
    const active = (eventRows ?? []).find((row) => row.status === "active");
    activeSessionId.current = active?.id ?? null;
  }, [supabase]);

  useEffect(() => {
    void loadData();
    const { data } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession);
      setUser(nextSession?.user ?? null);
      if (!nextSession) {
        setContacts([]);
        setEvents([]);
      } else {
        window.setTimeout(() => void loadData(), 0);
      }
    });
    return () => {
      data.subscription.unsubscribe();
      stopLocationWatch();
    };
  }, [loadData, stopLocationWatch, supabase]);

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true); setError(""); setMessage("");
    const { error: authError } = await supabase.auth.signInWithOtp({
      email: email.trim(),
      options: { emailRedirectTo: window.location.origin },
    });
    if (authError) setError(authError.message);
    else setMessage("Check your email for the secure sign-in link.");
    setBusy(false);
  }

  async function addContact(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!user) return;
    setBusy(true); setError(""); setMessage("");
    const used = new Set(contacts.map((item) => item.slot));
    const slot = [1, 2, 3, 4].find((candidate) => !used.has(candidate));
    if (!slot) {
      setError("You already have four active trusted contacts. Remove one before adding another.");
      setBusy(false); return;
    }
    const { error: insertError } = await supabase.from("trusted_contacts").insert({
      owner_id: user.id,
      slot,
      contact_name: contactName.trim(),
      phone_number: phone.trim(),
      relationship: relationship.trim() || null,
      whatsapp_opt_in: whatsappOptIn,
      is_active: true,
    });
    if (insertError) setError(insertError.message);
    else {
      setContactName(""); setPhone(""); setRelationship(""); setWhatsappOptIn(false);
      setMessage("Trusted contact added.");
      await loadData();
    }
    setBusy(false);
  }

  async function removeContact(id: string) {
    setBusy(true); setError(""); setMessage("");
    const { error: updateError } = await supabase.from("trusted_contacts").update({ is_active: false }).eq("id", id);
    if (updateError) setError(updateError.message);
    else { setMessage("Contact deactivated."); await loadData(); }
    setBusy(false);
  }

  async function sendEmergencyNotification(id: string) {
    const { data, error: invokeError } = await supabase.functions.invoke("notify-whatsapp", { body: { sessionId: id } });
    if (invokeError) {
      setError("SOS session is active, but WhatsApp dispatch could not be confirmed: " + invokeError.message);
      return;
    }
    setMessage(
      "WhatsApp provider accepted " + (data?.acceptedByProvider ?? 0) +
      " of " + (data?.requested ?? 0) +
      " notification requests. Provider acceptance is not proof of delivery."
    );
  }

  async function activateSOS() {
    if (!user || busy || activeSessionId.current) return;
    if (!navigator.geolocation) { setError("Location is unavailable in this browser."); return; }
    setBusy(true); setError(""); setMessage("");
    navigator.geolocation.getCurrentPosition(async (position) => {
      const { data: created, error: createError } = await supabase.from("emergency_sessions").insert({
        owner_id: user.id,
        status: "active",
        last_latitude: position.coords.latitude,
        last_longitude: position.coords.longitude,
        last_accuracy_m: position.coords.accuracy,
      }).select("id").single();

      if (createError || !created) {
        setError(createError?.message ?? "Could not create emergency session.");
        setBusy(false); return;
      }

      activeSessionId.current = created.id;
      await supabase.from("location_points").insert({
        session_id: created.id,
        latitude: position.coords.latitude,
        longitude: position.coords.longitude,
        accuracy_m: position.coords.accuracy,
      });
      setMessage("SOS session created and initial location saved. Requesting WhatsApp alerts.");
      setBusy(false);
      await sendEmergencyNotification(created.id);
      await loadData();

      watchId.current = navigator.geolocation.watchPosition(async (next) => {
        const sid = activeSessionId.current;
        if (!sid) return;
        const point = {
          session_id: sid,
          latitude: next.coords.latitude,
          longitude: next.coords.longitude,
          accuracy_m: next.coords.accuracy,
        };
        const [{ error: pointError }, { error: updateError }] = await Promise.all([
          supabase.from("location_points").insert(point),
          supabase.from("emergency_sessions").update({
            last_latitude: next.coords.latitude,
            last_longitude: next.coords.longitude,
            last_accuracy_m: next.coords.accuracy,
          }).eq("id", sid).eq("status", "active"),
        ]);
        if (pointError || updateError) setError("Location update failed. Check network and permissions.");
      }, (geoError) => setError("Live location updates stopped: " + geoError.message), {
        enableHighAccuracy: true, maximumAge: 5000, timeout: 20000,
      });
    }, (geoError) => {
      setError("Could not obtain GPS location: " + geoError.message);
      setBusy(false);
    }, { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 });
  }

  async function endSOS(id: string) {
    if (!window.confirm("End this emergency session?")) return;
    setBusy(true); setError(""); setMessage("");
    stopLocationWatch();
    const { error: updateError } = await supabase.from("emergency_sessions").update({
      status: "resolved", ended_at: new Date().toISOString(),
    }).eq("id", id).eq("status", "active");
    if (updateError) setError(updateError.message);
    else {
      activeSessionId.current = null;
      setMessage("Emergency session marked resolved. Verify separately that contacts have received the update.");
      await loadData();
    }
    setBusy(false);
  }

  if (!session) {
    return (
      <main className="shell" style={{ maxWidth: 520, paddingTop: 70 }}>
        <div className="eyebrow">Personal safety network</div>
        <h1 style={{ fontSize: 38, marginBottom: 8 }}>SAFEGUARD</h1>
        <p className="muted">Sign in to manage trusted contacts and emergency sessions.</p>
        <form className="panel stack" onSubmit={signIn}>
          <label><span className="label">Email address</span><input className="field" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" /></label>
          <button className="button full" disabled={busy}>{busy ? "Sending…" : "Send secure sign-in link"}</button>
          {message && <p className="success">{message}</p>}
          {error && <p className="error">{error}</p>}
        </form>
        <p className="muted" style={{ fontSize: 12, marginTop: 18 }}>For immediate danger in India, call 112. This software is not an emergency-response service.</p>
      </main>
    );
  }

  const active = events.find((item) => item.status === "active");

  return (
    <main className="shell">
      <header className="topbar">
        <div><div className="brand">SAFEGUARD</div><div className="muted" style={{ fontSize: 12, marginTop: 5 }}>GUARDIAN CONSOLE</div></div>
        <div className="row"><span className="pill"><span className="dot" /> Signed in</span><button className="button secondary" onClick={() => void supabase.auth.signOut()}>Sign out</button></div>
      </header>

      <section className="stack" style={{ marginBottom: 22 }}>
        <div className="eyebrow">Personal safety network</div>
        <h1 style={{ fontSize: "clamp(30px,5vw,48px)", lineHeight: 1.05, margin: 0 }}>Your safety, connected.</h1>
        <p className="muted" style={{ margin: 0 }}>Manage trusted contacts and start a location-sharing emergency session.</p>
      </section>

      {message && <p className="success">{message}</p>}
      {error && <p className="error">{error}</p>}
      <div className="notice" style={{ marginBottom: 18 }}>
        This web version can share GPS only while the page/browser remains active and location permission is available. It cannot guarantee background tracking or background camera/microphone recording on iPhone. Use the native iOS client for the next milestone.
      </div>

      <div className="grid">
        <section className="panel stack" style={{ alignItems: "center", textAlign: "center" }}>
          <div className="eyebrow">Emergency control</div>
          {active ? <><span className="pill" style={{ color: "#fca5a5" }}>● ACTIVE EMERGENCY</span><p className="muted">Location sharing session is active.</p><button className="button danger full" onClick={() => void endSOS(active.id)} disabled={busy}>End emergency session</button></> :
            <><button className="sos" onClick={() => void activateSOS()} disabled={busy}>{busy ? "…" : "SOS"}</button><strong>Press to activate emergency</strong><p className="muted" style={{ fontSize: 13, maxWidth: 310 }}>Creates an emergency session, captures GPS and requests WhatsApp notifications for opted-in contacts.</p></>}
          <a href="tel:112" className="button secondary full" style={{ textDecoration: "none", textAlign: "center" }}>Call India's emergency number 112</a>
        </section>

        <section className="panel stack">
          <div className="row between"><div><div className="eyebrow">Trusted network</div><h2 style={{ margin: "6px 0 0" }}>Contacts</h2></div><span className="pill">{contacts.length}/4 active</span></div>
          {contacts.length === 0 && <p className="muted">Add up to four trusted contacts. Get their permission before sending WhatsApp alerts.</p>}
          {contacts.map((contact) => <div className="contact" key={contact.id}><div><strong>{contact.contact_name}</strong><div className="muted" style={{ fontSize: 12 }}>{contact.phone_number} · Slot {contact.slot}</div><div className="muted" style={{ fontSize: 11 }}>{contact.whatsapp_opt_in ? "WhatsApp opt-in recorded" : "WhatsApp alerts disabled"}</div></div><button className="button secondary" disabled={busy} onClick={() => void removeContact(contact.id)}>Remove</button></div>)}
          {contacts.length < 4 && <form className="stack" onSubmit={addContact} style={{ marginTop: 8 }}>
            <label><span className="label">Contact name</span><input className="field" required value={contactName} onChange={(e) => setContactName(e.target.value)} placeholder="Trusted person" /></label>
            <label><span className="label">WhatsApp number (include country code)</span><input className="field" required value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+91XXXXXXXXXX" /></label>
            <label><span className="label">Relationship (optional)</span><input className="field" value={relationship} onChange={(e) => setRelationship(e.target.value)} placeholder="Family / friend" /></label>
            <label className="row" style={{ alignItems: "flex-start", fontSize: 12, color: "#c4c8d0" }}><input type="checkbox" checked={whatsappOptIn} onChange={(e) => setWhatsappOptIn(e.target.checked)} /> This contact has agreed to receive WhatsApp emergency alerts at this number.</label>
            <button className="button full" disabled={busy}>{busy ? "Saving…" : "Add trusted contact"}</button>
          </form>}
        </section>
      </div>

      <section className="panel stack" style={{ marginTop: 18 }}>
        <div className="row between"><div><div className="eyebrow">Activity</div><h2 style={{ margin: "6px 0 0" }}>Recent emergency sessions</h2></div><button className="button secondary" onClick={() => void loadData()}>Refresh</button></div>
        {events.length === 0 && <p className="muted">No emergency sessions recorded.</p>}
        {events.map((item) => <div className="contact" key={item.id}><div><strong>{item.status.toUpperCase()}</strong><div className="muted" style={{ fontSize: 12 }}>{new Date(item.started_at).toLocaleString()}</div>{item.last_latitude !== null && item.last_longitude !== null && <a target="_blank" rel="noreferrer" className="muted" href={"https://maps.google.com/?q=" + item.last_latitude + "," + item.last_longitude}>Open last location ↗</a>}</div><span className="pill">{item.id.slice(0, 8)}</span></div>)}
      </section>

      <footer className="muted" style={{ fontSize: 12, marginTop: 24, lineHeight: 1.6 }}>
        SAFEGUARD is an additional safety tool, not a substitute for emergency services. Verify notification delivery with each contact. Location and recordings are sensitive personal data; configure retention and access permissions before production use.
      </footer>
    </main>
  );
}
