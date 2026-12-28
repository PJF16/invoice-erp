import { invoiceBadge, invoiceFilter, invoiceFilters, invoiceState, invoiceStatusWhere, startOfToday } from "@/lib/invoice-status";
import { compareInvoices } from "@/lib/invoice-order";
import { invoiceSearchWhere } from "@/lib/invoice-search";
import { DocumentFilters } from "@/components/document-filters";
import { ListPagination } from "@/components/list-pagination";
import { readListQuery, type ListParams } from "@/lib/list-query";
import { openAmount } from "@/lib/payments";
import type { Prisma } from "@/lib/generated/prisma/client";
import Link from "next/link";
import { prisma } from "@/lib/prisma";
import { eur, formatDate } from "@/lib/format";

export const dynamic = "force-dynamic";

export default async function InvoicesPage({
  searchParams,
}: {
  searchParams: Promise<ListParams>;
}) {
  const params = await searchParams;
  const { status } = params;
  const query = readListQuery(params);
  const today = startOfToday();
  const statusFilter = invoiceFilter(status);
  const where: Prisma.InvoiceWhereInput = {
    issueDate: query.dateRange,
    AND: [invoiceStatusWhere(statusFilter, today), invoiceSearchWhere(query.q)],
  };
  // Vor dem Seitenumbruch numerisch sortieren, auch bei Präfixen und wechselnder Stellenzahl.
  const keys = query.sort === "amount_desc" ? null : await prisma.invoice.findMany({
    where,
    select: { id: true, issueDate: true, number: true },
  });
  const pagination = query.pagination(keys?.length ?? await prisma.invoice.count({ where }));
  const compare = compareInvoices(query.sort);
  const page = keys?.sort(compare).slice(pagination.skip, pagination.skip + pagination.take);
  const invoices = await prisma.invoice.findMany({
    where: page ? { id: { in: page.map(({ id }) => id) } } : where,
    orderBy: page ? undefined : [{ grossTotal: "desc" }, { id: "desc" }],
    take: pagination.take,
    skip: page ? 0 : pagination.skip,
    include: { stornoInvoices: { select: { id: true } }, customer: { select: { name: true } } },
  });
  if (page) invoices.sort(compare);

  return (
    <div className="mx-auto max-w-[100rem]">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">Rechnungen</h1>
          <p className="text-sm text-gray-500">{pagination.total} Rechnungen</p>
        </div>
        <div className="flex gap-2">
          <Link
            href="/invoices/new"
            className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
          >
            + Neue Rechnung
          </Link>
        </div>
      </div>

      <DocumentFilters params={params} amounts searchPlaceholder="Nummer, Kunde, Artikel oder Inhalt…">
        <label className="text-sm font-medium">Status
          <select name="status" defaultValue={statusFilter ?? ""} className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm">
            <option value="">Alle Status</option>
            {Object.entries(invoiceFilters).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
      </DocumentFilters>
      <div className="overflow-x-auto rounded-xl border border-gray-200 bg-white shadow-sm">
        <table className="w-full min-w-[48rem] text-sm">
          <thead>
            <tr className="border-b border-gray-200 text-left text-xs uppercase tracking-wide text-gray-500">
              <th className="px-4 py-3">Nummer</th>
              <th className="px-4 py-3">Kunde</th>
              <th className="px-4 py-3">Datum</th>
              <th className="px-4 py-3">Fällig</th>
              <th className="px-4 py-3 text-right">Brutto</th>
              <th className="px-4 py-3 text-right">Offen</th>
              <th className="px-4 py-3">Status</th>
            </tr>
          </thead>
          <tbody>
            {invoices.length === 0 && (
              <tr>
                <td colSpan={7} className="px-4 py-8 text-center text-gray-500">
                  Keine Rechnungen für diese Filter gefunden.
                </td>
              </tr>
            )}
            {invoices.map((inv) => {
              const badge = invoiceBadge(inv);
              const state = invoiceState(inv);
              const receivable = state === "UNPAID" || state === "PAID";
              const overdue = state === "UNPAID" && openAmount(inv) > 0 && inv.dueDate < today;
              return (
                <tr key={inv.id} className="border-b border-gray-100 last:border-0 hover:bg-gray-50">
                  <td className="px-4 py-3 font-medium">
                    <Link href={`/invoices/${inv.id}`} className="hover:text-blue-700 hover:underline">
                      {inv.number ?? "(Entwurf)"}
                    </Link>
                  </td>
                  <td className="px-4 py-3">{inv.customerName || inv.customer.name}</td>
                  <td className="px-4 py-3 text-gray-500">{formatDate(inv.issueDate)}</td>
                  <td className={`px-4 py-3 ${overdue ? "font-medium text-red-700" : "text-gray-500"}`}>{formatDate(inv.dueDate)}{overdue && <span className="block text-xs">Überfällig</span>}</td>
                  <td className="px-4 py-3 text-right font-semibold tabular-nums">
                    {eur.format(Number(inv.grossTotal))}
                  </td>
                  <td className="px-4 py-3 text-right font-semibold tabular-nums">{receivable ? eur.format(Math.max(0, openAmount(inv))) : "–"}</td>
                  <td className="px-4 py-3">
                    <span className={`inline-block rounded-full border px-2 py-0.5 text-xs font-medium ${badge.className}`}>
                      {badge.label}
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <ListPagination {...pagination} params={params} />
    </div>
  );
}
