import assert from "node:assert/strict";
import test from "node:test";
import { calculateDocumentTotals } from "../lib/document-totals";
import { invoiceSchema, offerSchema, softwareItemSchema } from "../lib/validation";
import { parseLocalizedNumber } from "../lib/localized-input";

const document = {
  customerId: "customer-1",
  issueDate: "2026-09-15",
  lines: [
    { description: "Beratung", quantity: 2, unitPrice: 50, taxRate: 20 },
    { description: "Buch", quantity: 1, unitPrice: 30, taxRate: 10 },
    { description: "Rabatt", quantity: 1, unitPrice: parseLocalizedNumber("-10,50"), taxRate: 20 },
  ],
};

test("Rabatte mindern bei Rechnungen und Angeboten nur die zugehörige Steuergruppe", () => {
  const invoice = invoiceSchema.parse({ ...document, dueDate: "2026-10-15" });
  const offer = offerSchema.parse({ ...document, validUntil: "2026-10-15" });
  for (const { lines } of [invoice, offer]) {
    const totals = calculateDocumentTotals(lines, true);
    assert.deepEqual(totals.taxBreakdown, [
      { rate: 20, net: 89.5, tax: 17.9 },
      { rate: 10, net: 30, tax: 3 },
    ]);
    assert.equal(totals.grossTotal, 140.4);
    assert.equal(calculateDocumentTotals(lines, false).grossTotal, 119.5);
  }
});

test("Mengen bleiben positiv und Katalogpreise dürfen nicht negativ sein", () => {
  const lines = [{ ...document.lines[0], quantity: -1 }];
  assert.equal(invoiceSchema.safeParse({ ...document, lines, dueDate: "2026-10-15" }).success, false);
  assert.equal(offerSchema.safeParse({ ...document, lines, validUntil: "2026-10-15" }).success, false);
  assert.equal(softwareItemSchema.safeParse({ name: "Lizenz", unitPrice: -1 }).success, false);
});
