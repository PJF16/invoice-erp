"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { eur } from "@/lib/format";

type Preview = {
  token?: string;
  summary: {
    invoices: number;
    credits: number;
    unknown: number;
    canceled: number;
    net: number;
    skipped: number;
    unmatched: number;
    expenses: number;
    pdfs: string[];
    skippedPdfs: number;
  };
};
const button =
  "rounded-lg bg-blue-600 px-4 py-2 text-sm text-white disabled:opacity-50";
const endpoint = "/api/invoices/history";

export function SumUpImport() {
  const router = useRouter();
  const [preview, setPreview] = useState<Preview>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const s = preview?.summary;
  return (
    <form
      className="mb-5 space-y-3 rounded-xl border border-gray-200 bg-white p-4 text-sm"
      onSubmit={async (event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const data = new FormData(form);
        if (preview?.token) data.set("confirm", preview.token);
        setBusy(true);
        setError("");
        try {
          const response = await fetch(endpoint, {
            method: "POST",
            body: data,
          });
          const result = await response.json();
          if (!response.ok) throw Error(result.error);
          setPreview(result);
          if (!result.token) {
            form.reset();
            router.refresh();
          }
        } catch (e) {
          setPreview(undefined);
          setError(e instanceof Error ? e.message : "Import fehlgeschlagen.");
        } finally {
          setBusy(false);
        }
      }}
    >
      <p className="font-semibold">SumUp-Dateien importieren</p>
      <p>
        Rechnungen, Gutschriften und optional Zahlungen als XLSX gemeinsam
        wählen. Original-PDFs können auch später ergänzt werden (max. 25 MB je
        Import).
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <input
          type="file"
          name="files"
          required
          multiple
          accept=".xlsx,.pdf"
          disabled={busy}
          onChange={() => {
            setPreview(undefined);
            setError("");
          }}
          className="max-w-full file:mr-3 file:rounded-lg file:bg-gray-100 file:p-2"
        />
        <button className={button} disabled={busy}>
          {busy
            ? "Bitte warten …"
            : preview?.token
              ? "Import bestätigen"
              : "Vorschau"}
        </button>
      </div>
      {error && (
        <p role="alert" className="text-red-700">
          {error}
        </p>
      )}
      {s && (
        <div role="status" className="rounded-lg bg-blue-50 p-3 leading-6">
          <strong>
            {preview?.token ? "Vorschau" : "Import abgeschlossen"} ·{" "}
            {s.invoices} neue Rechnungen · {s.credits} Gutschriften ·{" "}
            {eur.format(s.net)} netto ohne Stornos
          </strong>
          <p>
            {s.unknown} ungeklärt · {s.canceled} storniert · {s.skipped}{" "}
            vorhandene Belege übersprungen
          </p>
          <p>
            Ignoriert: {s.unmatched} Zahlungen ohne Rechnung in dieser Auswahl,{" "}
            {s.expenses} sonstige Buchungen, {s.skippedPdfs} vorhandene PDFs.
          </p>
          {s.pdfs.length > 0 && (
            <p>PDF-Zuordnung laut Dateiname: {s.pdfs.join(", ")}</p>
          )}
        </div>
      )}
    </form>
  );
}

export function PaymentEditor({
  number,
  revision,
  status,
  paidOn,
}: {
  number: string;
  revision: number;
  status: string;
  paidOn: string;
}) {
  const router = useRouter();
  const [value, setValue] = useState(status);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <form
      className="flex flex-wrap items-center gap-2"
      onSubmit={async (event) => {
        event.preventDefault();
        const date = new FormData(event.currentTarget).get("date") || null;
        setBusy(true);
        setError("");
        try {
          const response = await fetch(endpoint, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              number,
              revision,
              status: value,
              paidOn: date,
            }),
          });
          if (!response.ok) throw Error((await response.json()).error);
          router.refresh();
        } catch (e) {
          setError(
            e instanceof Error ? e.message : "Speichern fehlgeschlagen.",
          );
        } finally {
          setBusy(false);
        }
      }}
    >
      <select
        aria-label={"Zahlungsstatus " + number}
        className="rounded-lg border p-2"
        value={value}
        onChange={(event) => setValue(event.target.value)}
      >
        <option value="UNKNOWN">Ungeklärt</option>
        <option value="OPEN">Offen</option>
        <option value="PARTIAL">Teilbezahlt</option>
        <option value="PAID">Bezahlt</option>
      </select>
      {value === "PAID" && (
        <label>
          Bezahlt am{" "}
          <input
            name="date"
            type="date"
            defaultValue={paidOn}
            className="rounded-lg border p-2"
          />
        </label>
      )}
      <button disabled={busy} className={button}>
        Speichern
      </button>
      {error && (
        <span role="alert" className="text-red-700">
          {error}
        </span>
      )}
    </form>
  );
}
