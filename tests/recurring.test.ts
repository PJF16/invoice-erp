import test from "node:test";
import assert from "node:assert/strict";
import { hasRecurringBacklog } from "../lib/dates";
import { recurringInvoiceSchema } from "../lib/validation";

test("Nächste Ausführung darf frühestens heute (Wien) sein", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-27T23:15:00Z") });
  const parse = (nextRun: string) => recurringInvoiceSchema.safeParse({
    name: "Abo", customerId: "test", nextRun,
    lines: [{ description: "Wartung", quantity: 1, unitPrice: 10 }],
  });
  for (const date of ["05.01.2026", "2026-12-27", "2026-12-27T12:00:00Z"]) {
    assert.equal(parse(date).error?.issues[0].path[0], "nextRun");
  }
  assert.ok(parse("2026-12-28").success);
  assert.ok(parse("05.01.2027").success);
});

test("Ab dem zweiten fälligen Termin stoppt die Automatik", () => {
  const start = new Date("2026-01-05");
  const today = new Date("2026-12-28");
  assert.ok(hasRecurringBacklog(start, "MONTHLY", today));
  assert.ok(hasRecurringBacklog(start, "QUARTERLY", today));
  assert.equal(hasRecurringBacklog(start, "YEARLY", today), false);
  const end = new Date("2026-01-31");
  assert.equal(hasRecurringBacklog(end, "MONTHLY", new Date("2026-02-27")), false);
  assert.ok(hasRecurringBacklog(end, "MONTHLY", new Date("2026-02-28")));
});
