import Link from "next/link";

export default function PrivacyDraftPage() {
  return (
    <main className="shell" style={{ maxWidth: 820 }}>
      <header className="topbar">
        <div>
          <div className="brand">SAFEGUARD</div>
          <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>
            PRIVACY POLICY DRAFT (PENDING LEGAL REVIEW)
          </div>
        </div>
        <Link href="/" className="button secondary sm" style={{ textDecoration: "none" }}>
          Back to console
        </Link>
      </header>

      <article className="panel stack">
        <div className="notice">
          <strong>Draft Notice:</strong> This document is an engineering draft describing SAFEGUARD&apos;s data lifecycle. It has not been reviewed by qualified legal counsel and must not be treated as legal advice or a formal compliance certification under India&apos;s Digital Personal Data Protection Act, 2023 (DPDP Act) or other applicable laws.
        </div>

        <h1 style={{ margin: "6px 0 0" }}>Privacy &amp; Data Lifecycle</h1>

        <section className="stack-sm">
          <h2 style={{ fontSize: 17, margin: "6px 0 0" }}>1. Data Collected</h2>
          <p className="muted" style={{ margin: 0 }}>
            SAFEGUARD stores only user-provided account identifiers (email address, display name), up to four trusted contacts (name, E.164 phone number, optional relationship, explicit WhatsApp opt-in timestamp), emergency session metadata, GPS coordinates captured while active, optional user-initiated audio/video evidence stored in a private Storage bucket, guardian access grants, and security audit logs.
          </p>
        </section>

        <section className="stack-sm">
          <h2 style={{ fontSize: 17, margin: "6px 0 0" }}>2. Location &amp; Recording Transparency</h2>
          <p className="muted" style={{ margin: 0 }}>
            Web GPS updates and browser MediaRecorder capture operate strictly while the browser tab remains foregrounded and permitted. Silent or covert microphone/camera activation is prohibited across all SAFEGUARD clients. Users are solely responsible for obtaining any required consent before recording identifiable individuals.
          </p>
        </section>

        <section className="stack-sm">
          <h2 style={{ fontSize: 17, margin: "6px 0 0" }}>3. Guardian Sharing &amp; Access Isolation</h2>
          <p className="muted" style={{ margin: 0 }}>
            Listing a phone number as a trusted contact never grants dashboard access. Guardians gain read-only visibility only after explicitly accepting an email-bound invitation and only within the exact scopes authorized by the account owner (`sessions`, `live location`, `location history`, `evidence`). Access can be revoked immediately, and view activity is recorded in `guardian_audit_logs`.
          </p>
        </section>

        <section className="stack-sm">
          <h2 style={{ fontSize: 17, margin: "6px 0 0" }}>4. Retention, Export, and Deletion</h2>
          <p className="muted" style={{ margin: 0 }}>
            Evidence recordings support 7-, 30-, or 90-day retention windows enforced server-side unless an explicit retention hold is placed. Scheduled retention cleanup removes expired Storage files and records purge status. Account owners can export their data in JSON format or permanently delete their account and private Storage objects from the Account &amp; Privacy tab when no SOS session is active.
          </p>
        </section>

        <section className="stack-sm">
          <h2 style={{ fontSize: 17, margin: "6px 0 0" }}>5. Hosting Region &amp; Cross-Border Notice</h2>
          <p className="muted" style={{ margin: 0 }}>
            The development database is currently hosted in Supabase region <code>ap-northeast-1</code> (Tokyo). Production deployment for Indian users should undergo legal review under the DPDP Act, 2023 and evaluate regional hosting (such as Mumbai <code>ap-south-1</code>).
          </p>
        </section>
      </article>
    </main>
  );
}
