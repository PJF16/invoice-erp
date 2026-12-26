"use client";

import { safeFetch as fetch } from "@/lib/client-fetch";

import { useState } from "react";
import { useRouter } from "next/navigation";

export function ReminderButton({
  invoiceId,
  number,
  customerEmail,
  smtpConfigured,
}: {
  invoiceId: string;
  number: string;
  customerEmail: string | null;
  smtpConfigured: boolean;
}) {
  const router = useRouter();
  const [loading, setLoading] = useState(false);

  const disabled = !smtpConfigured || !customerEmail;
  const title = !customerEmail
    ? "Kunde hat keine E-Mail-Adresse"
    : !smtpConfigured
      ? "SMTP nicht konfiguriert"
      : undefined;

  async function remind() {
    if (!confirm(`Zahlungserinnerung zu ${number} an ${customerEmail} senden?`)) return;
    setLoading(true);
    const res = await fetch(`/api/invoices/${invoiceId}/remind`, { method: "POST" });
    setLoading(false);
    if (res.ok) {
      router.refresh();
    } else {
      const data = await res.json().catch(() => null);
      alert(data?.error ?? "Versand fehlgeschlagen");
    }
  }

  return (
    <button
      onClick={remind}
      disabled={disabled || loading}
      title={title}
      className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-700 hover:bg-amber-100 disabled:cursor-not-allowed disabled:opacity-50"
    >
      {loading ? "Sende…" : "Erinnerung senden"}
    </button>
  );
}

export function ReminderReview({ invoiceId, eventId, recipient, createdAt }: {
  invoiceId: string; eventId: string; recipient: string; createdAt: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function review(accepted: boolean) {
    const question = accepted
      ? "Hat der Mailserver die Erinnerung angenommen? Die Mahnstufe wird erhöht."
      : "Hat der Mailserver die Erinnerung sicher nicht angenommen? Der erneute Versand wird freigegeben, auch für die Automatik.";
    if (!confirm(question)) return;
    setBusy(true);
    const response = await fetch(`/api/invoices/${invoiceId}/remind`, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ eventId, accepted }),
    });
    if (!response.ok) alert((await response.json().catch(() => null))?.error ?? "Prüfung fehlgeschlagen");
    setBusy(false);
    router.refresh();
  }

  return (
    <div className="text-xs text-amber-900">
      <p>Versand an {recipient} vom {createdAt} am Mailserver prüfen.</p>
      <button disabled={busy} onClick={() => review(true)} className="mr-3 font-semibold underline">Angenommen</button>
      <button disabled={busy} onClick={() => review(false)} className="font-semibold underline">Nicht angenommen</button>
    </div>
  );
}
