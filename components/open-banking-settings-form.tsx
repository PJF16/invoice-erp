"use client";

import { BankHistory } from "./bank-history";
import { useEffect, useState } from "react";
import { useSettingsSection } from "./settings-workspace";
import { safeFetch } from "@/lib/client-fetch";
import type { bankingSource, listBankAccounts } from "@/lib/open-banking";

type Source = Awaited<ReturnType<typeof bankingSource>>;
type Accounts = Awaited<ReturnType<typeof listBankAccounts>>;
const button = "rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50";
const field = "mt-1 block w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm";

export function OpenBankingSettingsForm({ initialSource }: { initialSource: Source }) {
  const { section } = useSettingsSection();
  const [source, setSource] = useState(initialSource);
  const [accounts, setAccounts] = useState<Accounts | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [reload, setReload] = useState(0);

  useEffect(() => {
    if (section !== "banking" || source === "NONE" || accounts !== null) return;
    let active = true;
    safeFetch("/api/open-banking/accounts").then(async (response) => {
      const data = await response.json().catch(() => null);
      if (!active) return;
      if (response.ok && Array.isArray(data)) setAccounts(data);
      else setError(data?.error ?? "Konten konnten nicht geladen werden.");
    });
    return () => { active = false; };
  }, [section, source, accounts, reload]);

  async function save(body: object | null, success: string) {
    setBusy(true);
    setError("");
    setMessage("");
    const response = await safeFetch("/api/open-banking/settings", {
      method: body ? "PUT" : "DELETE",
      headers: { "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await response.json().catch(() => null);
    setBusy(false);
    if (!response.ok || !data?.source) {
      setError(data?.error ?? "Einstellungen konnten nicht gespeichert werden.");
      return false;
    }
    setSource(data.source);
    setAccounts(data.accounts ?? null);
    setMessage(success);
    return true;
  }

  async function upload(form: HTMLFormElement) {
    const input = new FormData(form);
    const file = input.get("bundle");
    if (!(file instanceof File) || !file.size || file.size > 65536) {
      setError("Bitte eine JSON-Datei mit maximal 64 KB auswählen.");
      return;
    }
    try {
      const credentials = await file.text();
      if (await save({ credentials, apiKey: input.get("apiKey") }, "Zugang geprüft und gespeichert.")) form.reset();
    } catch {
      setError("Die Datei konnte nicht gelesen werden.");
    }
  }

  const eur = accounts?.filter((a) => a.currency === "EUR") ?? [];
  return (
    <div className="space-y-5">
      <section className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
        <h2 className="font-semibold">open-banking.io</h2>
        <p className="mt-1 text-sm text-gray-600">
          {source === "DATABASE" ? "Zugangsdaten sind verschlüsselt gespeichert." : source === "ENV" ? "Der Zugang ist über die Serverkonfiguration eingerichtet." : "Noch kein Zugang hinterlegt."}
        </p>
        <p className="mt-3 text-sm text-gray-600">
          Unter <a className="text-blue-700 underline" href="https://open-banking.io/en/developers" target="_blank" rel="noreferrer">Developers</a> die JSON-Datei mit dem privaten Schlüssel exportieren. Alle Personen mit Rechnungsrechten können die Konten und importierten Eingänge sehen.
        </p>
        <form className="mt-4 space-y-4" onSubmit={(event) => { event.preventDefault(); void upload(event.currentTarget); }}>
          <label className="block text-sm font-medium">Zugangsdaten (JSON)
            <input className={field} type="file" name="bundle" accept=".json,application/json" required />
          </label>
          <label className="block text-sm font-medium">API-Schlüssel (nur falls in der Datei nicht enthalten)
            <input className={field} type="password" name="apiKey" autoComplete="new-password" />
          </label>
          <div className="flex flex-wrap gap-3">
            <button disabled={busy} className={button}>Zugang prüfen und speichern</button>
            {source === "DATABASE" && <button type="button" disabled={busy} className="text-sm text-red-700" onClick={() => {
              if (confirm("Gespeicherte Zugangsdaten entfernen? Eine vorhandene Serverkonfiguration wird wieder aktiv. Importdaten und Starttermine bleiben erhalten.")) {
                void save(null, "Gespeicherte Zugangsdaten entfernt.");
              }
            }}>Zugangsdaten entfernen</button>}
          </div>
        </form>
      </section>
      {busy && <p role="status" className="text-sm">Einstellungen werden geprüft …</p>}
      {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
      {message && <p role="status" className="rounded-lg bg-green-50 p-3 text-sm text-green-800">{message}</p>}
      {source !== "NONE" && (
        <section className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-semibold">Importbeginn je Konto</h2>
            <button type="button" className="text-sm text-blue-700" disabled={busy} onClick={() => {
              setError(""); setMessage(""); setAccounts(null); setReload((n) => n + 1);
            }}>Konten neu laden</button>
          </div>
          <p className="mt-1 text-sm text-gray-600">Der tägliche Abgleich startet ab dem gewählten Buchungstag. Ohne Datum berücksichtigt der erste Lauf die letzten 30 Tage. Der manuelle Abruf bleibt dann zeitlich unbegrenzt.</p>
          {!accounts && !error && <p className="mt-4 text-sm">Konten werden geladen …</p>}
          {accounts && !eur.length && <p className="mt-4 text-sm">Keine EUR-Konten verbunden.</p>}
          {eur.length > 0 && <form onSubmit={(event) => {
            event.preventDefault();
            const values = new FormData(event.currentTarget);
            const dates = eur.map((a) => ({ accountId: a.id, importFrom: values.get(a.id) || null }));
            void save({ accounts: dates }, "Importbeginn gespeichert.");
          }}>
            {eur.map((a) => (
              <label key={a.id + a.importFrom} className="my-4 flex flex-wrap items-center justify-between gap-3 border-t border-gray-100 pt-4 text-sm">
                <span className="min-w-0 break-words"><strong>{a.name}</strong><br />{a.iban || a.id} · {a.bank}</span>
                <span>Import ab<input type="date" name={a.id} defaultValue={a.importFrom ?? ""} className={field} disabled={busy} /></span>
              </label>
            ))}
            <button disabled={busy} className={button}>Importbeginn speichern</button>
          </form>}
        </section>
      )}
      {eur.length > 0 && <BankHistory accounts={eur} />}
    </div>
  );
}
