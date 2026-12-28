import assert from "node:assert/strict";
import test from "node:test";
import { invoiceBadge, invoiceFilter, invoiceStatusWhere, startOfToday } from "../lib/invoice-status";

const sent = { type: "INVOICE", status: "SENT", stornoInvoices: [] } as const;
const today = new Date("2026-07-14T22:00:00Z");

test("Storno hat Vorrang vor Versand und Zahlungsstatus", () => {
  const invoice = { ...sent, stornoInvoices: [{ id: "storno" }] };
  assert.equal(invoiceBadge(invoice).label, "Storniert");
  assert.equal(invoiceBadge({ ...invoice, status: "PAID" }).label, "Storniert");
  assert.equal(invoiceBadge({ ...sent, status: "CANCELED", stornoInvoices: [] }).label, "Storniert");
  assert.equal(invoiceBadge({ ...sent, type: "CREDIT_NOTE", stornoInvoices: [] }).label, "Stornorechnung");
  assert.deepEqual(invoiceStatusWhere("CANCELED", today), {
    type: "INVOICE", OR: [{ status: "CANCELED" }, { stornoInvoices: { some: {} } }],
  });
});

test("Offen und versendet ergeben denselben Filter und dieselbe Anzeige", () => {
  for (const status of ["OPEN", "SENT"] as const) {
    assert.equal(invoiceBadge({ ...sent, status, stornoInvoices: [] }).label, "Unbezahlt");
    assert.equal(invoiceFilter(status), "UNPAID");
  }
  assert.deepEqual(invoiceStatusWhere("UNPAID", today), {
    type: "INVOICE", status: { in: ["OPEN", "SENT"] }, stornoInvoices: { none: {} },
  });
});

test("Überfällig gilt erst nach dem Fälligkeitstag in Wien", () => {
  assert.deepEqual(startOfToday(new Date("2026-07-15T12:00:00Z")), today);
  assert.deepEqual(startOfToday(new Date("2026-12-15T12:00:00Z")), new Date("2026-12-14T23:00:00Z"));
  assert.deepEqual(invoiceStatusWhere(invoiceFilter("OVERDUE"), today), {
    ...invoiceStatusWhere("UNPAID", today), dueDate: { lt: today }, grossTotal: { gt: 0 },
  });
});
