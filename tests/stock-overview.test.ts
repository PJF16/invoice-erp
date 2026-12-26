import test from "node:test";
import assert from "node:assert/strict";
import { stockOptions, stockOverview } from "../lib/stock-overview";

const items = [
  { id: 1, stocks: [] },
  { id: 2, stocks: [{ warehouseId: "B", quantity: 1 }] },
  { id: 3, stocks: [{ warehouseId: "A", quantity: 5 }, { warehouseId: "B", quantity: 1 }] },
];

test("summiert alle Lager und trennt Nullbestand von knappen Mengen", () => {
  const { rows, counts } = stockOverview(items, undefined, stockOptions("alle", "5"));
  assert.deepEqual(rows.map((r) => r.quantity), [0, 1, 6]);
  assert.deepEqual(counts, { alle: 3, leer: 1, knapp: 1, darueber: 1 });
});

test("wertet fehlende Lagerzeilen als leer und die Grenze inklusive aus", () => {
  const { rows, counts } = stockOverview(items, "A", stockOptions("knapp", "5"));
  assert.deepEqual(rows.map((r) => r.quantity), [5]);
  assert.deepEqual(counts, { alle: 3, leer: 2, knapp: 1, darueber: 0 });
  assert.equal(rows[0].item.stocks.length, 2);
  assert.deepEqual(stockOverview(items, "A", stockOptions("leer", "5")).rows.map((r) => r.item.id), [1, 2]);
});

test("berücksichtigt eigene Grenzen und verwirft ungültige Filter", () => {
  assert.equal(stockOverview(items, undefined, stockOptions("darueber", "6")).rows.length, 0);
  for (const limit of ["0", "-1", "1.5", ["1"], undefined]) {
    assert.deepEqual(stockOptions("unbekannt", limit), { filter: "alle", threshold: 5 });
  }
});
