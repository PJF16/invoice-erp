"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { safeFetch } from "@/lib/client-fetch";

const fields = { IBAN: "Gegen-IBAN ist", NAME: "Name enthält", TEXT: "Buchungstext enthält" };
const input = "min-w-0 rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm";
type Rule = { id: string; accountKey: string; field: string; value: string };

export function BankRules({ accounts, rules, selected }: {
  accounts: { key: string; label: string }[]; rules: Rule[]; selected: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  async function change(form?: HTMLFormElement, id?: string) {
    if (id && !confirm("Regel entfernen? Umsätze ohne weiteren Ausschlussgrund werden zur manuellen Prüfung geöffnet.")) return;
    setBusy(true);
    setError("");
    setMessage("");
    const response = await safeFetch("/api/bank-exclusions" + (id ? "?id=" + encodeURIComponent(id) : ""), {
      method: id ? "DELETE" : "POST", headers: { "Content-Type": "application/json" },
      body: form ? JSON.stringify(Object.fromEntries(new FormData(form))) : undefined,
    });
    const data = await response.json().catch(() => null);
    setBusy(false);
    if (!response.ok || !data) return setError(data?.error ?? "Regel konnte nicht geändert werden.");
    form?.reset();
    setMessage(id ? `Regel entfernt. Wieder geöffnet: ${data.reopened}.` : `Regel gespeichert. Neu ausgeschlossen: ${data.excluded}.`);
    router.refresh();
  }
  return (
    <details className="rounded-xl border border-gray-200 bg-white p-4 text-sm">
      <summary className="cursor-pointer font-semibold">Ausschlussregeln für den Bankabgleich ({rules.length} eigene)</summary>
      <p className="mt-3 text-gray-600">Eigenüberweisungen zwischen bekannten eigenen IBANs oder mit dem Buchungstext „Eigenüberweisung“ werden automatisch ausgeschlossen.</p>
      <p className="mt-2 text-gray-600">Jede Regel gilt einzeln für bestehende und neue Umsätze. Bereits verbuchte Zahlungen und manuell wieder geöffnete Umsätze bleiben unverändert.</p>
      <form className="my-4 flex flex-wrap gap-2" onSubmit={(event) => { event.preventDefault(); void change(event.currentTarget); }}>
        <select name="accountKey" aria-label="Regel für Konto" defaultValue={selected} className={input + " max-w-full sm:max-w-64"}>
          <option value="">Alle Konten</option>
          {accounts.map((a) => <option key={a.key} value={a.key}>{a.label}</option>)}
        </select>
        <select aria-label="Kriterium" name="field" className={input}>
          {Object.entries(fields).map(([field, label]) => <option key={field} value={field}>{label}</option>)}
        </select>
        <input name="value" aria-label="Suchwert" required minLength={3} maxLength={200} className={input + " flex-auto"} placeholder="IBAN, Name oder Text" />
        <button disabled={busy} className="rounded-lg bg-blue-600 px-4 py-2 font-medium text-white disabled:opacity-50">Regel anwenden</button>
      </form>
      {error && <p role="alert" className="text-red-700">{error}</p>}
      {message && <p role="status" className="text-green-700">{message}</p>}
      {rules.map((rule) => (
        <div key={rule.id} className="mt-2 flex items-center justify-between gap-4 border-t border-gray-100 pt-2">
          <span className="min-w-0 break-words">{accounts.find((a) => a.key === rule.accountKey)?.label || rule.accountKey || "Alle Konten"} · {fields[rule.field as keyof typeof fields]} <strong>{rule.value}</strong></span>
          <button type="button" className="text-red-700" disabled={busy} onClick={() => change(undefined, rule.id)}>Entfernen</button>
        </div>
      ))}
    </details>
  );
}

export function BankRowAction({ id, reopen }: { id: string; reopen: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function update() {
    setBusy(true);
    const response = await safeFetch("/api/bank-reconciliation/" + id, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: reopen ? "REOPEN" : "IGNORE" }),
    });
    setBusy(false);
    if (!response.ok) return setError((await response.json().catch(() => null))?.error ?? "Änderung fehlgeschlagen.");
    setError("");
    router.refresh();
  }
  return <>
    <button className="text-blue-700 hover:underline disabled:opacity-50" disabled={busy} onClick={update}>
      {reopen ? "Wieder öffnen" : "Ignorieren"}
    </button>
    {error && <p role="alert" className="text-red-700">{error}</p>}
  </>;
}
