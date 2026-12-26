import Link from "next/link";
import { prisma } from "@/lib/prisma";
import { stockFilters, stockOptions, stockOverview } from "@/lib/stock-overview";
import { StockActions } from "@/components/stock-actions";
import { StockPrint } from "@/components/stock-print";

export const dynamic = "force-dynamic";

type Params = Partial<Record<"lager" | "q" | "status" | "grenze", string | string[]>>;

export default async function StockPage({ searchParams }: { searchParams: Promise<Params> }) {
  const params = await searchParams;
  const q = typeof params.q === "string" ? params.q.trim() : "";
  const lager = typeof params.lager === "string" ? params.lager : "";
  const { filter, threshold } = stockOptions(params.status, params.grenze);
  const match = { contains: q.replace(/[\\%_]/g, "\\$&"), mode: "insensitive" as const };
  const [warehouses, items, customers] = await Promise.all([
    prisma.warehouse.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } }),
    prisma.item.findMany({
      where: q ? { OR: [{ name: match }, { sku: match }, { barcode: match }] } : undefined,
      orderBy: [{ name: "asc" }, { id: "asc" }],
      select: {
        id: true, name: true, sku: true, barcode: true,
        stocks: { select: { warehouseId: true, quantity: true } },
      },
    }),
    prisma.customer.findMany({
      orderBy: { name: "asc" },
      select: { id: true, name: true, customerNumber: true },
    }),
  ]);

  const names = new Map(warehouses.map((w) => [w.id, w.name]));
  if (lager && !names.has(lager)) {
    return <p>Dieses Lager ist nicht verfügbar. <Link className="underline" href="/stock">Alle Lager anzeigen</Link></p>;
  }
  const { counts, rows } = stockOverview(items, lager || undefined, { filter, threshold });
  const labels = {
    alle: "Alle Artikel",
    leer: "Kein Bestand",
    knapp: threshold === 1 ? "Knapp · 1 Stück" : `Knapp · 1–${threshold} Stück`,
    darueber: `Über ${threshold} Stück`,
  };
  const input = "rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm";

  return (
    <div className="mx-auto max-w-[100rem]">
      <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">
            <span className="print:hidden">Bestand</span>
            <span className="hidden print:inline">Inventur · Zählliste</span>
          </h1>
          <p className="text-sm text-gray-500">
            {names.get(lager) ?? "Alle Lager zusammen"} · {rows.length} Artikel
            <span className="hidden print:inline"> · {labels[filter]}{q && ` · Suche „${q}“`}</span>
          </p>
        </div>
        {rows.length > 0 && <StockPrint />}
      </div>
      <p className="mb-5 hidden text-sm print:block">Zähldatum __________________   Gezählt von __________________________</p>
      <form key={JSON.stringify([lager, q, threshold, filter])} className="mb-4 flex flex-wrap items-center gap-2 print:hidden" method="GET">
        <input type="hidden" name="status" value={filter} />
        <select name="lager" aria-label="Lager" defaultValue={lager} className={`${input} max-w-full`}>
          <option value="">Alle Lager</option>
          {warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
        </select>
        <input type="search" name="q" defaultValue={q} aria-label="Artikel suchen"
          placeholder="Artikel, SKU oder Barcode" className={`${input} min-w-0 flex-1`} />
        <label className="flex items-center gap-2 text-sm">
          Knapp bis
          <input type="number" name="grenze" min={1} max={999999999} required
            defaultValue={threshold} className={`${input} w-24`} /> Stück
        </label>
        <button className="rounded-lg bg-gray-900 px-4 py-2 text-sm font-medium text-white hover:bg-gray-700">
          Filtern
        </button>
        <Link href="/stock" className="p-2 text-sm text-gray-600 hover:underline">Zurücksetzen</Link>
      </form>
      <nav aria-label="Bestandsfilter" className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4 print:hidden">
        {stockFilters.map((key) => (
          <Link key={key} href={{ pathname: "/stock", query: { lager, q, grenze: threshold, status: key } }}
            aria-current={filter === key ? "page" : undefined}
            className={`rounded-xl border px-4 py-3 text-sm hover:border-blue-400 ${
              filter === key ? "border-blue-600 bg-blue-50 text-blue-900" : "border-gray-200 bg-white text-gray-600"
            }`}>
            {labels[key]}
            <span className="mt-1 block text-xl font-semibold tabular-nums">{counts[key]}</span>
          </Link>
        ))}
      </nav>
      <div className="overflow-x-auto rounded-xl border border-gray-200 bg-white shadow-sm print:overflow-visible print:shadow-none">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-gray-200 text-left text-xs uppercase tracking-wide text-gray-500">
              <th className="px-4 py-3">Artikel</th>
              <th className="px-4 py-3">SKU</th>
              <th className="px-4 py-3 text-right print:hidden">Menge</th>
              <th className="px-4 py-3 print:hidden">Verteilung · alle Lager</th>
              <th className="px-4 py-3 text-right print:hidden">Aktionen</th>
              <th className="hidden w-24 px-4 py-3 print:table-cell">Gezählt</th>
              <th className="hidden w-1/4 px-4 py-3 print:table-cell">Notiz</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr><td colSpan={5} className="px-4 py-8 text-center text-gray-500">
                {q || filter !== "alle" ? "Keine Artikel für diese Filter gefunden." : "Keine Artikel vorhanden. Lege unter „Artikel“ welche an."}
              </td></tr>
            )}
            {rows.map(({ item, quantity, status }) => (
              <tr key={item.id} className="break-inside-avoid border-b border-gray-100 last:border-0 hover:bg-gray-50 print:border-gray-400">
                <td className="px-4 py-3 font-medium print:break-all">
                  <Link href={`/items/${item.id}`} className="hover:text-blue-700 hover:underline">{item.name}</Link>
                  <span className="hidden text-xs print:block">{item.barcode}</span>
                </td>
                <td className="px-4 py-3 text-gray-500 print:break-all">{item.sku ?? "–"}</td>
                <td className={`px-4 py-3 text-right font-semibold tabular-nums print:hidden ${
                  status === "leer" ? "text-red-600" : status === "knapp" ? "text-amber-700" : ""
                }`}>{quantity}</td>
                <td className="px-4 py-3 text-xs text-gray-500 print:hidden">
                  {item.stocks.filter((s) => s.quantity !== 0)
                    .map((s) => `${names.get(s.warehouseId)}: ${s.quantity}`).join(" · ") || "–"}
                </td>
                <td className="px-4 py-3 text-right print:hidden">
                  <StockActions itemId={item.id} itemName={item.name} stocks={item.stocks}
                    warehouses={warehouses} customers={customers} defaultWarehouseId={lager || undefined} />
                </td>
                <td className="hidden border-l border-gray-400 print:table-cell" />
                <td className="hidden border-l border-gray-400 print:table-cell" />
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
