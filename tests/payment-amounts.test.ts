import test from "node:test";
import assert from "node:assert/strict";
import { openAmount, skontoAmount, skontoDeadline } from "../lib/payment-amounts";
import { daysOverdue, startOfToday } from "../lib/reminders";
import { invoiceLineSchema, recurringLineSchema } from "../lib/validation";

test("Skonto wird auch bei halben Cent kaufmännisch gerundet", () => {
  const skontoGranted = skontoAmount({ grossTotal: 106.75, skontoPercent: 2 });
  assert.equal(skontoGranted, 2.14);
  assert.equal(openAmount({ grossTotal: 106.75, paidTotal: 104.61, skontoGranted }), 0);
});

test("Wiener Kalendertage bleiben über beide Zeitumstellungen erhalten", () => {
  assert.deepEqual(startOfToday(new Date("2026-03-29T12:00Z")), new Date("2026-03-28T23:00Z"));
  assert.deepEqual(startOfToday(new Date("2026-10-25T12:00Z")), new Date("2026-10-24T22:00Z"));
  assert.equal(daysOverdue(new Date("2026-03-28T23:00Z"), new Date("2026-03-29T22:00Z")), 1);
  assert.equal(daysOverdue(new Date("2026-10-24T22:00Z"), new Date("2026-10-25T22:59Z")), 0);
  assert.equal(skontoDeadline({ issueDate: new Date("2026-10-24T22:00Z"), skontoPercent: 2, skontoDays: 1 })?.toISOString(), "2026-10-26T00:00:00.000Z");
});

test("Kleinstmengen können nicht als Nullposition gespeichert werden", () => {
  for (const schema of [invoiceLineSchema, recurringLineSchema]) {
    const line = { description: "Service", unitPrice: 42, quantity: 0.001 };
    assert.equal(schema.safeParse(line).success, false);
    assert.ok(schema.safeParse({ ...line, quantity: 0.01 }).success);
  }
});
