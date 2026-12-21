"use client";

import { useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";

const field = "mt-1 block w-full rounded-lg border border-gray-300 px-3 py-2 text-sm";

export function InvoiceRecipientEditor({ id, revision, name, address, uid, currentUid }: {
  id: string;
  revision: number;
  name: string;
  address: string;
  uid: string | null;
  currentUid: string | null;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(uid ?? "");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [refreshing, startTransition] = useTransition();

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setSaving(true);
    setError("");
    try {
      const response = await fetch(`/api/invoices/${id}/recipient`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ revision, ...Object.fromEntries(data) }),
      });
      if (!response.ok) {
        setError((await response.json()).error || "Änderung fehlgeschlagen.");
        return;
      }
      startTransition(() => router.refresh());
      setEditing(false);
    } catch {
      setError("Speichern fehlgeschlagen. Bitte Verbindung prüfen.");
    } finally {
      setSaving(false);
    }
  }

  if (!editing) return (
    <button type="button" disabled={refreshing} className="mt-3 text-sm font-medium text-blue-600 hover:underline"
      onClick={() => { setError(""); setValue(uid ?? ""); setEditing(true); }}>
      {refreshing ? "Wird aktualisiert …" : "Empfänger bearbeiten"}
    </button>
  );

  return (
    <form onSubmit={save} className="mt-3 border-t border-gray-200 pt-3 text-sm">
      <fieldset disabled={saving} className="space-y-3">
        <label className="block">Name
          <input className={field} name="customerName" defaultValue={name} required maxLength={250} />
        </label>
        <label className="block">Anschrift
          <textarea className={field} name="customerAddress" defaultValue={address} rows={3} required={!!address} maxLength={500} />
        </label>
        <label className="block">UID
          <input className={field} name="customerUid" value={value} onChange={e => setValue(e.target.value)} maxLength={50} />
        </label>
        {currentUid && currentUid !== value && (
          <button type="button" className="text-xs text-blue-600 hover:underline" onClick={() => setValue(currentUid)}>
            UID aus Kundendaten übernehmen ({currentUid})
          </button>
        )}
        <p className="text-xs text-gray-600">
          Nur diese Rechnung wird berichtigt. Kunde, Steuerbehandlung und Beträge bleiben gleich.
          Eine bereits versendete Rechnung bitte erneut versenden.
        </p>
        {error && <p role="alert" className="text-red-700">{error}</p>}
        <div className="flex items-center gap-4">
          <button className="rounded-lg bg-blue-600 px-3 py-2 font-medium text-white hover:bg-blue-700 disabled:opacity-50">
            {saving ? "Speichere …" : "Berichtigung speichern"}
          </button>
          <button type="button" onClick={() => setEditing(false)}>Abbrechen</button>
        </div>
      </fieldset>
    </form>
  );
}
