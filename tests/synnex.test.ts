import test from "node:test";
import assert from "node:assert/strict";
import { collectSubscriptions, demoPage } from "../lib/synnex-import";
import { draftGap, intervalFor } from "../lib/synnex";
import { synnexActionSchema } from "../lib/validation";

test("StreamOne verwendet den Abrechnungszyklus unabhängig von der Vertragslaufzeit", async () => {
  const offsets: number[] = [];
  const rows = await collectSubscriptions(async (offset) => {
    offsets.push(offset);
    return { ...demoPage, items: demoPage.items.slice(offset, offset + 2) };
  });
  assert.deepEqual(offsets, [0, 2]);
  assert.equal(rows[0].term, "P1Y");
  assert.equal(intervalFor(rows[0].cycle), "MONTHLY");
  assert.equal(intervalFor(rows[1].cycle), "YEARLY");
  assert.equal(intervalFor("unknown"), null);
  assert.equal(rows[1].renew, false);
  assert.equal(rows[0].quantity, 12);
  assert.equal(rows[0].reportedCost, "9.5 EUR");
});
test("Unvollständige oder doppelte Seiten und ungültige Mengen brechen den Import ab", async () => {
  await assert.rejects(collectSubscriptions(async () => ({ ...demoPage, items: [] })));
  await assert.rejects(
    collectSubscriptions(async () => ({ ...demoPage, items: demoPage.items.slice(0, 1) })),
  );
  await assert.rejects(
    collectSubscriptions(async () => ({
      totalCount: 1,
      items: [{ ...demoPage.items[0], subscriptionTotalLicenses: "-4" }],
    })),
  );
});
test("Zuordnungen akzeptieren nur gültige Einkaufspreise und eine Version", () => {
  const data = {
    action: "map",
    id: "a",
    version: new Date().toISOString(),
    customerId: null,
    softwareItemId: null,
  };
  for (const purchasePrice of [null, 0, 9.99])
    assert.ok(synnexActionSchema.safeParse({ ...data, purchasePrice }).success);
  for (const purchasePrice of [-1, 0.001, "", undefined])
    assert.ok(!synnexActionSchema.safeParse({ ...data, purchasePrice }).success);
});

test("Teilabdeckung reserviert den zusätzlichen Entwurf genau einmal", () => {
  assert.equal(draftGap(12, 9, 0, 0), 3);
  assert.equal(draftGap(12, 9, 0, 3), 0);
  assert.equal(draftGap(12, 9, 9, 3), 0);
  assert.equal(draftGap(12, 9, 11, 0), 1);
  assert.equal(draftGap(12, 15, 0, 0), 0);
});
