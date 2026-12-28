import { test } from "node:test";
import assert from "node:assert/strict";
import { strToU8, zipSync } from "fflate";
import { archiveStatus, parseSumUp } from "../lib/sumup";
import { archivePaymentSchema } from "../lib/validation";

function file(values: Record<string, string>) {
  const rows = [Object.keys(values), Object.values(values)].map(
    (values, i) =>
      "<row>" +
      values
        .map(
          (value, j) =>
            `<c r="${String.fromCharCode(65 + j)}${i + 1}" t="inlineStr"><is><t>${value}</t></is></c>`,
        )
        .join("") +
      "</row>",
  );
  return zipSync({
    "xl/worksheets/sheet1.xml": strToU8(
      "<worksheet><sheetData>" + rows.join("") + "</sheetData></worksheet>",
    ),
  });
}

const invoice = {
  "Invoice No.": "0001",
  Datum: "9.6.2026",
  Kunde: "Test &amp; Co",
  Währung: "EUR",
  Nettobetrag: "9.99",
  "USt.-Betrag": "2",
  Gesamtbetrag: "11.99",
  Zahlungsstatus: "Unbezahlt",
};

test("Nur unbezahlte SumUp-Rechnungen 2026 sind ungeklärt", () => {
  assert.equal(archiveStatus("Unbezahlt", 2025), "OPEN");
  assert.equal(archiveStatus("Unbezahlt", 2026), "UNKNOWN");
  assert.equal(archiveStatus("Teilweise bezahlt", 2026), "PARTIAL");
  assert.equal(archiveStatus("Vollständig bezahlt", 2026), "PAID");
  assert.equal(archiveStatus("Storniert", 2026), "CANCELED");
  assert.throws(() => archiveStatus("Entwurf", 2026));
});

test("SumUp liest Belegnummern und Kalendertage unverändert und trennt Fremdzahlungen", () => {
  const { documents, unmatched, expenses } = parseSumUp([
    file({ "Zahlung für": "Rechnung", "Nr.": "20250001" }),
    file({ "Zahlung für": "Ausgabe", "Nr.": "0001" }),
    file(invoice),
    file({ ...invoice, "No.": "CN-1" }),
  ]);
  assert.equal(unmatched, 1);
  assert.equal(expenses, 1);
  assert.equal(documents[0].number, "0001");
  assert.equal(documents[0].customerName, "Test & Co");
  assert.equal(
    documents[0].issueDate.toISOString(),
    "2026-06-09T00:00:00.000Z",
  );
  assert.equal(documents[1].status, "CREDIT");
});

test("Doppelte Nummern, falsche Summen und ungültige Daten stoppen den Import", () => {
  assert.throws(() => parseSumUp([file(invoice), file(invoice)]), /Doppelte/);
  assert.throws(
    () => parseSumUp([file({ ...invoice, Gesamtbetrag: "12" })]),
    /Belegsumme/,
  );
  assert.throws(
    () => parseSumUp([file({ ...invoice, Datum: "31.2.2026" })]),
    /Datum/,
  );
});

test("Archivänderungen betreffen nur Zahlungsstatus und optionales Bezahldatum", () => {
  const edit = {
    number: "0001",
    revision: 0,
    status: "PAID",
    paidOn: "2026-06-17",
  };
  assert.ok(archivePaymentSchema.safeParse(edit).success);
  assert.ok(
    !archivePaymentSchema.safeParse({ ...edit, status: "OPEN" }).success,
  );
  assert.ok(
    !archivePaymentSchema.safeParse({
      ...edit,
      status: "CANCELED",
      paidOn: null,
    }).success,
  );
});
