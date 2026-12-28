import assert from "node:assert/strict";
import test from "node:test";
import type { Account, Transaction } from "@open-banking-io/client";
import { bankEntry, readStatement } from "../lib/open-banking";
import { paymentByNumberSchema, openBankingImportSchema } from "../lib/validation";

const credit = {
  id: "123", currency: "EUR", amount: "19.9000", creditDebitIndicator: "CRDT", status: "BOOK",
  bookingDate: "2026-12-10", valueDate: null, remittanceInformation: "RE-42", referenceNumber: "RF123",
  debtorName: "Muster", debtorIban: "AT123", note: null,
} as Transaction;
const query = { accountId: "a", from: "2026-12-01", to: "2026-12-31" };

test("Zahlung per Rechnungsnummer validiert Centbeträge und Datum", () => {
  const payment = { invoiceNumber: " RE-42 ", amount: 19.9, date: "2026-12-10" };
  const parsed = paymentByNumberSchema.parse(payment);
  assert.equal(parsed.invoiceNumber, "RE-42");
  assert.equal(parsed.method, "BANK_TRANSFER");
  for (const invalid of [{ amount: 0.001 }, { amount: -1 }, { invoiceNumber: " " }, { date: "2026-02-31" }]) {
    assert.equal(paymentByNumberSchema.safeParse({ ...payment, ...invalid }).success, false);
  }
  assert.equal(openBankingImportSchema.safeParse({ ...query, to: "2026-01-01" }).success, false);
});

test("Bankeingänge haben eine stabile Identität pro Konto und Bank-ID", () => {
  const entry = bankEntry(credit, "a")!;
  assert.equal(entry.valueDate.toISOString(), "2026-12-10T12:00:00.000Z");
  assert.equal(entry.description, "RE-42 · RF123");
  assert.equal(entry.fingerprint, bankEntry({ ...credit, note: "Zusatz" }, "a")!.fingerprint);
  assert.notEqual(entry.fingerprint, bankEntry(credit, "b")!.fingerprint);
  for (const change of [{ status: null }, { status: "" }, { status: "PDNG" }, { currency: "USD" }]) {
    assert.equal(bankEntry({ ...credit, ...change }, "a"), null);
  }
  for (const change of [{ amount: "0.001" }, { id: "" }, { bookingDate: null }]) {
    assert.throws(() => bankEntry({ ...credit, ...change }, "a"), /ungültiger/);
  }
});

test("überspringt gültige Nullbuchungen, prüft aber weiterhin Beträge und Buchungsdaten", () => {
  for (const amount of ["0", "0.00", "0.0000"]) {
    assert.equal(bankEntry({ ...credit, amount }, "a"), null);
    assert.equal(bankEntry({ ...credit, amount: "-" + amount, creditDebitIndicator: "DBIT" }, "a"), null);
  }
  for (const amount of ["", " ", "0,00", "-1", "0.001", "10000000000"]) {
    assert.throws(() => bankEntry({ ...credit, amount }, "a"), /ungültiger/);
  }
  assert.throws(() => bankEntry({ ...credit, amount: "0", bookingDate: null }, "a"), /ungültiger/);
});

test("liest nach einer Seite mit Kartenprüfungen weitere Ausgänge und Eingänge", async () => {
  const offsets: number[] = [];
  const client = {
    getAccounts: async () => [{ id: "a", currency: "EUR", iban: "AT999" } as Account],
    getTransactions: async (_id: string, page?: { offset?: number }) => {
      offsets.push(page!.offset!);
      const items = page?.offset
        ? [{ ...credit, creditDebitIndicator: "DBIT" }, { ...credit, id: "second" }]
        : Array.from({ length: 16 }, (_, i) => ({ ...credit, id: `check-${i}`, amount: "0.00", creditDebitIndicator: "DBIT" }));
      return { items, upcoming: [credit], total: 18, upcomingAsOf: null };
    },
  };
  await assert.rejects(readStatement(client, { ...query, accountId: "unknown" }), /nicht gefunden/);
  const statement = await readStatement(client, query);
  assert.deepEqual(offsets, [0, 16]);
  assert.equal(statement.parsedRows, 18);
  assert.equal(statement.rows.length, 2);
  assert.equal(statement.rows[0].amount, "-19.9000");
  assert.equal(statement.rows[1].amount, "19.9000");
  assert.equal(statement.rows[0].accountIban, "AT999");
});

test("filtert nach Buchungstag einschließlich beider Grenzen, auch wenn die Bank weitere Daten liefert", async () => {
  const items = ["2026-11-30", query.from, query.to, "2027-01-01"].map((bookingDate) => ({
    ...credit, id: bookingDate, bookingDate, valueDate: query.from,
  }));
  const statement = await readStatement({
    getAccounts: async () => [{ id: "a", currency: "EUR" } as Account],
    getTransactions: async () => ({ items, upcoming: [], total: items.length, upcomingAsOf: null }),
  }, query);
  assert.deepEqual(statement.rows.map((r) => r.sourceReference), [query.from, query.to]);
});

test("Tagesgrenzen in Wien, Erstimport und Nachholen nach Ausfall", async () => {
  const { bankDay, firstImportDay } = await import("../lib/bank-schedule");
  assert.equal(bankDay(new Date("2026-06-01T22:10:00Z")), "2026-06-02");
  assert.equal(bankDay(new Date("2026-12-01T22:10:00Z")), "2026-12-01");
  const today = new Date("2026-12-30");
  assert.deepEqual(firstImportDay(today, null), new Date("2026-12-01"));
  assert.deepEqual(firstImportDay(today, null, new Date("2026-11-30")), new Date("2026-11-30"));
  assert.deepEqual(firstImportDay(today, new Date("2026-12-29"), today), new Date("2026-12-29"));
});

test("fehlender Status und überlappende Seiten lassen den Abruf scheitern", async () => {
  for (const status of [null, "BOOK"]) {
    await assert.rejects(readStatement({
      getAccounts: async () => [{ id: "a", currency: "EUR" } as Account],
      getTransactions: async () => ({ items: [{ ...credit, status }], upcoming: [], total: 2, upcomingAsOf: null }),
    }, query), status ? /Doppelte Umsatz-ID/ : /Buchungsstatus fehlt/);
  }
});
