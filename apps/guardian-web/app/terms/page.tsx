import Link from "next/link";

export default function TermsDraftPage() {
  return (
    <main className="shell" style={{ maxWidth: 820 }}>
      <header className="topbar">
        <div>
          <div className="brand">SAFEGUARD</div>
          <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>
            TERMS OF USE DRAFT (PENDING LEGAL REVIEW)
          </div>
        </div>
        <Link href="/" className="button secondary sm" style={{ textDecoration: "none" }}>
          Back to console
        </Link>
      </header>

      <article className="panel stack">
        <div className="danger-box">
          <strong>Not an Emergency-Response Service:</strong> SAFEGUARD does not replace police, medical, fire, or emergency dispatch services. In immediate danger in India, call <strong>112</strong> directly.
        </div>

        <h1 style={{ margin: "6px 0 0" }}>Terms of Use (Draft)</h1>

        <section className="stack-sm">
          <h2 style={{ fontSize: 17, margin: "6px 0 0" }}>1. Best-Effort Technical Limits</h2>
          <p className="muted" style={{ margin: 0 }}>
            Browser geolocation, cellular connectivity, WhatsApp Business template delivery, and mobile OS background execution are all best-effort mechanisms that may be delayed, throttled, or interrupted by battery saving, OS restrictions, or network outages. Meta API acceptance is not proof of recipient delivery.
          </p>
        </section>

        <section className="stack-sm">
          <h2 style={{ fontSize: 17, margin: "6px 0 0" }}>2. Lawful Recording &amp; Recipient Consent</h2>
          <p className="muted" style={{ margin: 0 }}>
            You may only add trusted contacts who have explicitly consented to receive WhatsApp emergency alerts. You must not record patients, household members, or third parties without informed consent and applicable lawful authority.
          </p>
        </section>

        <section className="stack-sm">
          <h2 style={{ fontSize: 17, margin: "6px 0 0" }}>3. Safe Test Mode</h2>
          <p className="muted" style={{ margin: 0 }}>
            Use Safe Test Mode during evaluation and drills. Never send test emergency notifications to real contacts without their prior explicit agreement.
          </p>
        </section>
      </article>
    </main>
  );
}
