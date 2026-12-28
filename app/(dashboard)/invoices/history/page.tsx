import Link from "next/link";
import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { hasModule } from "@/lib/permissions";
import { prisma } from "@/lib/prisma";
import { eur, formatDate } from "@/lib/format";
import { readListQuery, type ListParams } from "@/lib/list-query";
import { DocumentFilters } from "@/components/document-filters";
import { ListPagination } from "@/components/list-pagination";
import { PaymentEditor, SumUpImport } from "@/components/sumup";
import type { ArchiveStatus } from "@/lib/generated/prisma/enums";
import type { Prisma } from "@/lib/generated/prisma/client";

const labels: Record<ArchiveStatus, string> = {
  UNKNOWN: "Ungeklärt",
  OPEN: "Offen",
  PAID: "Bezahlt",
  PARTIAL: "Teilbezahlt",
  CANCELED: "Storniert",
  CREDIT: "Gutschrift",
};

export default async function History({
  searchParams,
}: {
  searchParams: Promise<ListParams>;
}) {
  const session = await auth();
  if (!session?.user || !hasModule(session.user, "INVOICES")) redirect("/");
  const params = await searchParams;
  const query = readListQuery(params);
  const status = Object.hasOwn(labels, params.status ?? "")
    ? (params.status as ArchiveStatus)
    : undefined;
  const search = { contains: query.q, mode: "insensitive" as const };
  const where: Prisma.SumUpDocumentWhereInput = {
    status,
    issueDate: query.dateRange,
    OR: query.q
      ? [
          { number: search },
          { customerName: search },
          { customerNumber: search },
        ]
      : undefined,
  };
  const pagination = query.pagination(
    await prisma.sumUpDocument.count({ where }),
  );
  const docs = await prisma.sumUpDocument.findMany({
    where,
    skip: pagination.skip,
    take: pagination.take,
    omit: { pdf: true },
    orderBy:
      query.sort === "number"
        ? { number: "asc" }
        : [
            query.sort === "amount_desc"
              ? { grossTotal: "desc" }
              : { issueDate: query.sort === "date_asc" ? "asc" : "desc" },
            { number: "desc" },
          ],
  });
  return (
    <div className="mx-auto max-w-7xl">
      <Link href="/invoices" className="text-sm text-blue-700">
        ← Rechnungen
      </Link>
      <h1 className="mt-2 text-2xl font-semibold">SumUp-Archiv</h1>
      <p className="mb-5 mt-1 text-sm text-gray-600">
        Unbezahlte Rechnungen aus 2026 starten als ungeklärt. Änderungen gelten
        nur im Archiv und lösen keine Mahnungen oder Buchungen aus.
      </p>
      {session.user.role === "ADMIN" && <SumUpImport />}
      <DocumentFilters params={params} amounts>
        <label className="text-sm font-medium">
          Status
          <select
            name="status"
            defaultValue={status ?? ""}
            className="mt-1 w-full rounded-lg border p-2"
          >
            <option value="">Alle</option>
            {Object.entries(labels).map(([v, label]) => (
              <option key={v} value={v}>
                {label}
              </option>
            ))}
          </select>
        </label>
      </DocumentFilters>
      <div className="divide-y divide-gray-200 rounded-xl border border-gray-200 bg-white text-sm">
        {!docs.length && <p className="p-6">Keine passenden Archivbelege.</p>}
        {docs.map((d) => (
          <details key={d.number + "-" + d.revision} className="p-4">
            <summary className="cursor-pointer">
              <span className="inline-grid w-[95%] gap-2 align-middle sm:grid-cols-[1fr_1fr_2fr_1fr_1fr]">
                <strong>{d.number}</strong>
                <span>{formatDate(d.issueDate)}</span>
                <span>{d.customerName}</span>
                <span className="tabular-nums sm:text-right">
                  {eur.format(Number(d.grossTotal))}
                </span>
                <span
                  className={
                    d.status === "UNKNOWN"
                      ? "text-amber-700 sm:text-right"
                      : "sm:text-right"
                  }
                >
                  {labels[d.status]}
                </span>
              </span>
            </summary>
            <div className="mt-4 space-y-3 rounded-lg bg-gray-50 p-4">
              <p>
                Netto {eur.format(Number(d.netTotal))} · USt.{" "}
                {eur.format(Number(d.taxTotal))}{" "}
                {d.dueDate && "· Fällig " + formatDate(d.dueDate)}{" "}
                {d.customerNumber && "· SumUp-Kunde " + d.customerNumber}
              </p>
              <p>
                SumUp: {d.sourceStatus} {d.paymentInfo}
              </p>
              {d.pdfName && (
                <a
                  className="block text-blue-700 underline"
                  href={
                    "/api/invoices/history/pdf?number=" +
                    encodeURIComponent(d.number)
                  }
                >
                  Original-PDF herunterladen
                </a>
              )}
              {d.status !== "CANCELED" && d.status !== "CREDIT" && (
                <PaymentEditor
                  number={d.number}
                  revision={d.revision}
                  status={d.status}
                  paidOn={d.paidOn?.toISOString().slice(0, 10) ?? ""}
                />
              )}
            </div>
          </details>
        ))}
      </div>
      <ListPagination {...pagination} params={params} />
    </div>
  );
}
