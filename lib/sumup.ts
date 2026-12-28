import { unzipSync, strFromU8 } from "fflate";
import { XMLParser } from "fast-xml-parser";
import type { ArchiveStatus } from "@/lib/generated/prisma/enums";

type Cell = { r: string; t: string; is?: { t: string }; v?: string };
type Row = Record<string, string>;

function rows(data: Uint8Array): Row[] {
  // Native SumUp-Exporte verwenden Inline-Strings und lassen leere Zellen aus.
  const path = "xl/worksheets/sheet1.xml";
  const xml = unzipSync(data, {
    filter: (entry) => entry.name === path && entry.originalSize <= 8_000_000,
  })[path];
  if (!xml || xml.length > 8_000_000)
    throw Error("SumUp-Tabellenblatt fehlt oder ist zu groß.");
  const source = strFromU8(xml);
  if (/<!DOCTYPE|<!ENTITY/i.test(source)) throw Error("Ungültiges XML.");
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: "",
    parseTagValue: false,
    isArray: (name) => name === "row" || name === "c",
  });
  const sheet: { c: Cell[] }[] = parser.parse(source).worksheet.sheetData.row;
  const headers = new Map<string, string>();
  return sheet
    .map(({ c }, index) => {
      const row: Row = Object.create(null);
      for (const cell of c) {
        const col = cell.r.replace(/\d+$/, "");
        if (!["inlineStr", "n", undefined].includes(cell.t) || "f" in cell)
          throw Error("Bitte den unveränderten SumUp-Export verwenden.");
        const value = String(cell.is?.t ?? cell.v ?? "").trim();
        if (!index) headers.set(col, value);
        else row[headers.get(col) ?? col] = value;
      }
      return row;
    })
    .slice(1);
}

function date(raw: string) {
  const match = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(raw);
  if (!match) throw Error("Ungültiges Datum: " + raw);
  const iso = [
    match[3],
    match[2].padStart(2, "0"),
    match[1].padStart(2, "0"),
  ].join("-");
  const day = new Date(iso);
  if (isNaN(+day) || day.toISOString().slice(0, 10) !== iso)
    throw Error("Ungültiges Datum: " + raw);
  return day;
}

function cents(value: string) {
  if (!/^-?\d{1,10}([.,]\d{1,2})?$/.test(value ?? ""))
    throw Error("Ungültiger Betrag: " + value);
  return Math.round(Number(value.replace(",", ".")) * 100);
}

export function archiveStatus(status: string, year: number): ArchiveStatus {
  switch (status) {
    case "Storniert":
      return "CANCELED";
    case "Vollständig bezahlt":
      return "PAID";
    case "Teilweise bezahlt":
      return "PARTIAL";
    case "Unbezahlt":
      return year === 2026 ? "UNKNOWN" : "OPEN";
    default:
      throw Error("Unbekannter Zahlungsstatus: " + status);
  }
}

function documentRow(row: Row) {
  const credit = !!row["No."];
  const number = row[credit ? "No." : "Invoice No."];
  if (!number || number.length > 120 || !row.Kunde || row.Währung !== "EUR")
    throw Error("SumUp-Belegnummer, Kunde oder Währung EUR fehlt.");
  const issueDate = date(row.Datum);
  const net = cents(row.Nettobetrag),
    tax = cents(row["USt.-Betrag"]),
    gross = cents(row.Gesamtbetrag);
  if (net + tax !== gross) throw Error("Abweichende Belegsumme bei " + number);
  const sourceStatus = credit ? "Gutschrift" : row.Zahlungsstatus;
  const status: ArchiveStatus = credit
    ? "CREDIT"
    : archiveStatus(sourceStatus, issueDate.getUTCFullYear());
  return {
    number,
    issueDate,
    dueDate: row.Fälligkeitsdatum ? date(row.Fälligkeitsdatum) : null,
    customerName: row.Kunde,
    customerNumber: row["Kundennr."] || null,
    uid: row["EU-MwSt.-IdNr."] || null,
    netTotal: net / 100,
    taxTotal: tax / 100,
    grossTotal: gross / 100,
    sourceStatus,
    status,
    paymentInfo: row["Zahlungen (methode, betrag, datum, hinweise)"] || "",
  };
}

export function parseSumUp(files: Uint8Array[]) {
  const docs = new Map<string, ReturnType<typeof documentRow>>();
  const payments: Row[] = [];
  let expenses = 0;
  for (const file of files) {
    for (const row of rows(file)) {
      if ("Zahlung für" in row) {
        if (row["Zahlung für"] === "Rechnung") payments.push(row);
        else expenses++;
        continue;
      }
      const doc = documentRow(row);
      if (docs.has(doc.number))
        throw Error("Doppelte Nummer in Dateien: " + doc.number);
      docs.set(doc.number, doc);
    }
  }
  if (!docs.size)
    throw Error(
      "Bitte auch den Rechnungs- oder Gutschriftenbericht auswählen.",
    );
  let unmatched = 0;
  for (const payment of payments) {
    const doc = docs.get(payment["Nr."]);
    if (!doc || doc.status === "CREDIT") {
      unmatched++;
      continue;
    }
    if (payment.Währung !== "EUR")
      throw Error("Fremdwährung bei Zahlung " + doc.number);
    const day = date(payment["Payment date"]).toISOString().slice(0, 10);
    const amount = cents(payment.Betrag) / 100;
    doc.paymentInfo +=
      " Zahlungsbericht: " + day + " · " + amount + " EUR · " + payment.Konto;
  }
  return { documents: [...docs.values()], unmatched, expenses };
}
