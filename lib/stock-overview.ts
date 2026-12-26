export const stockFilters = ["alle", "leer", "knapp", "darueber"] as const;
type StockFilter = (typeof stockFilters)[number];

export function stockOptions(status: unknown, limit: unknown) {
  const filter = stockFilters.find((key) => key === status) ?? "alle";
  const threshold = typeof limit === "string" && /^[1-9]\d{0,8}$/.test(limit) ? Number(limit) : 5;
  return { filter, threshold };
}

type Stock = { warehouseId: string; quantity: number };

export function stockOverview<T extends { stocks: Stock[] }>(
  items: T[],
  warehouseId: string | undefined,
  { filter, threshold }: ReturnType<typeof stockOptions>,
) {
  const counts: Record<StockFilter, number> = { alle: items.length, leer: 0, knapp: 0, darueber: 0 };
  const rows = items.flatMap((item) => {
    const quantity = item.stocks.reduce(
      (sum, stock) => !warehouseId || stock.warehouseId === warehouseId ? sum + stock.quantity : sum,
      0,
    );
    const status = quantity === 0 ? "leer" : quantity <= threshold ? "knapp" : "darueber";
    counts[status]++;
    return filter === "alle" || status === filter ? [{ item, quantity, status }] : [];
  });
  return { counts, rows };
}
