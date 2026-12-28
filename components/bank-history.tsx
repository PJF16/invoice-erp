"use client";

import { useState } from "react";
import type { HistoryPreview } from "@/lib/bank-history";
import type { listBankAccounts } from "@/lib/open-banking";
import { safeFetch } from "@/lib/client-fetch";
import { eur, formatDate } from "@/lib/format";

const field = "mt-1 block w-full min-w-0 rounded-lg border border-gray-300 bg-white p-2";
const button = "rounded-lg bg-blue-600 px-4 py-2 font-medium text-white disabled:opacity-50";
const groups = [
  ["review", "Manuell prüfen"], ["merge", "CSV-Umsatz aktualisieren"],
  ["new", "Neu importieren"], ["known", "Bereits über Open Banking vorhanden"],
] as const;

export function BankHistory({ accounts }: { accounts: Awaited<ReturnType<typeof listBankAccounts>> }) {
  const [preview, setPreview] = useState<HistoryPreview>();
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const selected = Object.values(choices).filter(v => v && v !== "new" && v !== "skip");
  const duplicate = new Set(selected).size !== selected.length;
  const items = preview?.items ?? [];
  const count = items.filter(i => choices[i.fingerprint] !== "skip" && (i.status === "new" || i.status === "merge" || choices[i.fingerprint])).length;

  function reset() {
    setPreview(undefined);
    setChoices({});
    setError("");
    setMessage("");
  }

  async function submit(form: HTMLFormElement, apply: boolean) {
    if (apply && (!preview || !count || duplicate)) return;
    const query = Object.fromEntries(new FormData(form));
    setBusy(true);
    setError("");
    setMessage("");
    const response = await safeFetch("/api/open-banking/history", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query, confirmation: apply ? { token: preview?.token, choices: Object.fromEntries(Object.entries(choices).filter(([,v]) => v)) } : undefined }),
    });
    const data = await response.json().catch(() => null);
    setBusy(false);
    reset();
    if (!response.ok || !data) return setError(data?.error ?? "Abruf fehlgeschlagen.");
    if (data.preview) return setPreview(data.preview);
    const { merged, preserved, added, skipped } = data.result;
    setMessage(`${merged} CSV-Umsätze aktualisiert, ${preserved} Zahlungszuordnungen beibehalten, ${added} neu importiert, ${skipped} Prüffälle übersprungen.`);
  }

  return (
    <form className="space-y-4 rounded-xl border border-gray-200 bg-white p-5 text-sm shadow-sm"
      onSubmit={event => {
        event.preventDefault();
        void submit(event.currentTarget, (event.nativeEvent as SubmitEvent).submitter?.id === "apply-history");
      }}>
      <h2 className="text-base font-semibold">Historische Umsätze</h2>
      <p>Einmaliger Abruf auch vor „Import ab“. Der tägliche Importbeginn bleibt unverändert. Bestehende Zahlungen bleiben erhalten. Neue Umsätze werden keiner Rechnung automatisch zugeordnet.</p>
      <fieldset disabled={busy} onChange={reset} className="grid gap-3 sm:grid-cols-2">
        <label className="min-w-0 sm:col-span-2">EUR-Konto
          <select className={field} name="accountId" required>
            {accounts.map(a => <option key={a.id} value={a.id}>{a.name} · {a.iban || a.id}</option>)}
          </select>
        </label>
        <label>Von<input type="date" name="from" required className={field} /></label>
        <label>Bis<input type="date" name="to" required className={field} /></label>
      </fieldset>
      <button disabled={busy} className={button}>Vorschau laden</button>
      {busy && <p role="status">Umsätze werden geprüft …</p>}
      {error && <p role="alert" className="text-red-700">{error}</p>}
      {message && <p role="status" className="text-green-800">{message} <a className="underline" href="/konten">Zur Kontoübersicht</a></p>}
      {preview && !items.length && <p>Für diesen Zeitraum wurden keine gebuchten Umsätze geliefert.</p>}
      {!!items.length && <>
        <p className="font-medium">Vorschau · {items.length} Umsätze · Noch keine Änderungen gespeichert</p>
        {groups.map(([status, title]) => {
          const rows = items.filter(item => item.status === status);
          if (!rows.length) return null;
          return <details key={status} open={status === "review"} className="rounded-lg border border-gray-200">
            <summary className="cursor-pointer bg-gray-50 p-3 font-medium">{title} ({rows.length})</summary>
            <div className="max-h-96 divide-y divide-gray-200 overflow-auto">
              {rows.map(item => <article key={item.fingerprint} className="space-y-2 break-words p-3">
                <strong>{formatDate(item.date)} · {eur.format(item.amount)} · {item.name}</strong>
                <p>{item.iban} · Valuta {formatDate(item.value)} · {item.text}</p>
                {item.matches.map((m, i) => <p key={m.id} className="rounded bg-gray-50 p-2">
                  <strong>CSV {i+1} · {m.invoice ? "Rechnung " + m.invoice : "Ohne Zuordnung"}</strong>
                  <br />{m.account || "Konto unbekannt"} · Valuta {formatDate(m.value)} · Zeile {m.line} · {m.reference} · {m.text}
                </p>)}
                {(status === "new" || status === "merge") && <label className="flex items-center gap-2">
                  <input type="checkbox" disabled={busy} checked={choices[item.fingerprint] !== "skip"}
                    onChange={e => setChoices({ ...choices, [item.fingerprint]: e.target.checked ? "" : "skip" })} />
                  Übernehmen
                </label>}
                {status === "review" && <label className="block">Entscheidung
                  <select className={field} disabled={busy} value={choices[item.fingerprint] ?? ""}
                    onChange={e => setChoices({ ...choices, [item.fingerprint]: e.target.value })}>
                    <option value="">Überspringen</option>
                    {item.matches.map((m,i) => <option key={m.id} value={m.id}>Mit CSV {i+1} zusammenführen {m.invoice && "· " + m.invoice}</option>)}
                    <option value="new">Separat importieren (eigener Umsatz)</option>
                  </select>
                </label>}
              </article>)}
            </div>
          </details>;
        })}
        {duplicate && <p role="alert" className="text-red-700">Jeden CSV-Umsatz nur einmal auswählen.</p>}
        <button id="apply-history" disabled={busy || !count || duplicate} className={button}>Auswahl übernehmen ({count})</button>
      </>}
    </form>
  );
}
