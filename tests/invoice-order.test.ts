import assert from "node:assert/strict";
import test from "node:test";
import { compareInvoices } from "../lib/invoice-order";

function invoice(number: string | null, day = 28, hour = 0, id = String(number)) {
  return { id, number, issueDate: new Date(2026, 11, day, hour) };
}

test("Rechnungen nach Kalendertag und innerhalb des Tages nach Nummer sortieren", () => {
  const invoices = [
    invoice("20260277", 28, 17, "z"), invoice("20260278", 28, 8, "a"),
    ...["20260274", "20260275", "20260273", "20260276"].map(n => invoice(n, 27)),
    invoice("20260279", 26),
  ];
  const expected = ["20260278", "20260277", "20260276", "20260275", "20260274", "20260273", "20260279"];
  assert.deepEqual(invoices.sort(compareInvoices("date_desc")).map(i => i.number), expected);
  assert.deepEqual(invoices.sort(compareInvoices("date_asc")).map(i => i.number), expected.reverse());
});

test("Numerische Reihenfolge über Stellen- und Seitengrenzen, Entwürfe zuletzt", () => {
  const rows = Array.from({ length: 51 }, (_, i) => invoice("RE-2026-" + (999 + i)));
  rows.push(invoice(null));
  rows.sort(compareInvoices("date_desc"));
  assert.equal(rows[49].number, "RE-2026-1000");
  assert.equal(rows[50].number, "RE-2026-999");
  assert.equal(rows[51].number, null);
  const numbers = [invoice("10", 27), invoice("9"), invoice(null)];
  assert.deepEqual(numbers.sort(compareInvoices("number")).map(i => i.number), ["9", "10", null]);
});
