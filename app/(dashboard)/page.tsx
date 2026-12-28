import { auth } from "@/lib/auth";
import { hasModule } from "@/lib/permissions";
import { redirect } from "next/navigation";
import { openAmount } from "@/lib/payments";
import Link from "next/link";
import { prisma } from "@/lib/prisma";
import { eur, INVOICE_STATUS_LABELS } from "@/lib/format";
import { overdueWhere, daysOverdue } from "@/lib/reminders";
import { formatMailDate, MAIL_ERROR_LABELS } from "@/lib/mail-monitoring";

export const dynamic = "force-dynamic";

const monthFmt = new Intl.DateTimeFormat("de-AT", { month: "short" });

export default async function DashboardPage({ searchParams }: { searchParams: Promise<{ history?: string; year?: string }> }) {
  const session = await auth();
  if (!session?.user) redirect("/login");
  const canStock = hasModule(session.user, "STOCK");
  if (!hasModule(session.user, "INVOICES")) {
    const [items, movements] = canStock ? await Promise.all([prisma.item.count(), prisma.movement.count()]) : [0, 0];
    return <div className="mx-auto max-w-5xl"><h1 className="mb-6 text-2xl font-semibold">Dashboard</h1>
      {canStock ? <div className="grid gap-4 sm:grid-cols-2">
        <Link href="/stock" className="rounded-xl border border-gray-200 bg-white p-6 shadow-sm"><p className="text-sm text-gray-500">Bestand verwalten</p><p className="mt-2 text-2xl font-semibold">{items} Artikel</p></Link>
        <Link href="/movements" className="rounded-xl border border-gray-200 bg-white p-6 shadow-sm"><p className="text-sm text-gray-500">Bewegungshistorie</p><p className="mt-2 text-2xl font-semibold">{movements} Buchungen</p></Link>
      </div> : <p className="rounded-xl border border-gray-200 bg-white p-6">Für dein Konto sind noch keine Module freigeschaltet. Bitte wende dich an die Administration.</p>}
    </div>;
  }
  const now = new Date();
  const params = await searchParams;
  const includeHistory = params.history === "1";
  const year = Number(params.year) >= 1900 && Number(params.year) <= 9998 && Number.isInteger(Number(params.year)) ? Number(params.year) : now.getFullYear();
  const yearRange = { gte: new Date(Date.UTC(year, 0, 1)), lt: new Date(Date.UTC(year + 1, 0, 1)) };
  const lastMonth = year === now.getFullYear() ? now.getMonth() : 11;
  const chartRange = { gte: new Date(Date.UTC(year, lastMonth - 5, 1)), lt: new Date(Date.UTC(year, lastMonth + 1, 1)) };
  const revenueRange = { gte: new Date(Math.min(+yearRange.gte, +chartRange.gte)), lt: yearRange.lt };
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const mailSince = new Date(now.getTime() - 30 * 86_400_000);

  // Umsatz = finalisierte Rechnungen ohne Stornierte; Stornorechnungen bleiben
  // außen vor, da ihr Original ebenfalls nicht mitzählt (Paar hebt sich auf).
  const revenueWhere = {
    type: "INVOICE" as const,
    status: { in: ["OPEN", "SENT", "PAID"] as ("OPEN" | "SENT" | "PAID")[] },
    number: { not: null },
  };

  const [archive, openInvoices, overdue, current, latest, itemCount, movementsToday, mailTotal, mailProblems, latestMailProblems, overdueAggregate] =
    await Promise.all([
      includeHistory ? prisma.sumUpDocument.findMany({
        where: { status: { notIn: ["CANCELED", "CREDIT"] }, issueDate: revenueRange },
        select: { issueDate: true, customerName: true, netTotal: true },
      }) : [],
      prisma.invoice.findMany({
        where: { type: "INVOICE", status: { in: ["OPEN", "SENT"] } },
        select: { grossTotal: true, paidTotal: true, skontoGranted: true },
      }),
      prisma.invoice.findMany({
        where: overdueWhere(),
        orderBy: { dueDate: "asc" },
        take: 5,
        include: { customer: { select: { name: true } } },
      }),
      prisma.invoice.findMany({
        where: { ...revenueWhere, issueDate: revenueRange },
        select: { issueDate: true, customerName: true, netTotal: true, customer: { select: { name: true } } },
      }),
      prisma.invoice.findMany({
        orderBy: { createdAt: "desc" },
        take: 6,
        include: { customer: { select: { name: true } } },
      }),
      canStock ? prisma.item.count() : Promise.resolve(0),
      canStock ? prisma.movement.count({ where: { createdAt: { gte: startOfToday } } }) : Promise.resolve(0),
      prisma.mailEvent.count({ where: { createdAt: { gte: mailSince } } }),
      prisma.mailEvent.count({
        where: {
          createdAt: { gte: mailSince },
          status: { in: ["PARTIALLY_REJECTED", "REJECTED", "FAILED"] },
        },
      }),
      prisma.mailEvent.findMany({
        where: {
          createdAt: { gte: mailSince },
          status: { in: ["PARTIALLY_REJECTED", "REJECTED", "FAILED"] },
        },
        orderBy: { createdAt: "desc" },
        take: 3,
      }),
      prisma.invoice.aggregate({ where: overdueWhere(), _count: { _all: true }, _sum: { grossTotal: true, paidTotal: true, skontoGranted: true } }),
    ]);

  const overdueSum = openAmount({ grossTotal: overdueAggregate._sum.grossTotal ?? 0, paidTotal: overdueAggregate._sum.paidTotal ?? 0, skontoGranted: overdueAggregate._sum.skontoGranted ?? 0 });
  const openSum = openInvoices.reduce(
    (sum, i) => sum + (Number(i.grossTotal) - Number(i.paidTotal) - Number(i.skontoGranted)),
    0,
  );

  const revenueInvoices = [...current.map(i => ({ ...i, customerName: i.customerName || i.customer.name })), ...archive];
  const yearInvoices = revenueInvoices.filter(i => i.issueDate >= yearRange.gte);
  const yearTotal = yearInvoices.reduce((sum, i) => sum + Number(i.netTotal), 0);
  const monthInvoices = yearInvoices.filter(i => i.issueDate.getUTCMonth() === lastMonth);
  const monthTotal = monthInvoices.reduce((sum, i) => sum + Number(i.netTotal), 0);

  // Umsatz je Monat (letzte 6 Monate)
  const months: { key: string; label: string; total: number }[] = [];
  for (let i = 5; i >= 0; i--) {
    const d = new Date(year, lastMonth - i, 1);
    months.push({
      key: `${d.getFullYear()}-${d.getMonth()}`,
      label: monthFmt.format(d),
      total: 0,
    });
  }
  for (const inv of revenueInvoices) {
    const d = new Date(inv.issueDate.getUTCFullYear(), inv.issueDate.getUTCMonth(), 1);
    const month = months.find((m) => m.key === `${d.getFullYear()}-${d.getMonth()}`);
    if (month) month.total += Number(inv.netTotal);
  }
  const maxMonth = Math.max(...months.map((m) => m.total), 1);

  // Top-Kunden im ausgewählten Jahr
  const byCustomer = new Map<string, number>();
  for (const inv of yearInvoices) {
    const name = inv.customerName;
    byCustomer.set(name, (byCustomer.get(name) ?? 0) + Number(inv.netTotal));
  }
  const topCustomers = [...byCustomer.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
  const maxCustomer = Math.max(...topCustomers.map(([, v]) => v), 1);

  return (
    <div className="mx-auto max-w-5xl">
      <h1 className="mb-4 text-2xl font-semibold">Dashboard</h1>
      <form key={String(year) + includeHistory} className="mb-5 flex flex-wrap items-center gap-3 rounded-xl border border-gray-200 bg-white p-4 text-sm">
        <label>Umsatzjahr <input name="year" type="number" min="1900" max="9998" required defaultValue={year} className="w-24 rounded-lg border p-2" /></label>
        <label className="flex items-center gap-2"><input type="checkbox" name="history" value="1" defaultChecked={includeHistory} />Historische Daten einbeziehen</label>
        <button className="rounded-lg bg-blue-600 px-4 py-2 text-white">Anzeigen</button>
        <strong className="sm:ml-auto">{year} netto · {eur.format(yearTotal)}</strong>
        <p className="w-full text-xs text-gray-500">Umsatz und Top-Kunden {includeHistory ? "inklusive SumUp" : "nur aus dem ERP"}. Offene Posten und Mahnwesen zeigen immer den aktuellen ERP-Stand.</p>
      </form>

      <div className={`grid gap-4 sm:grid-cols-2 ${canStock ? "lg:grid-cols-4" : "lg:grid-cols-3"}`}>
        <div className="min-w-0 overflow-hidden rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
          <p className="text-xs font-medium uppercase tracking-wide text-gray-500">
            Umsatz {monthFmt.format(new Date(year, lastMonth, 1))} {year} (netto)
          </p>
          <p
            className="mt-1 truncate text-2xl font-bold tabular-nums"
            title={eur.format(monthTotal)}
          >
            {eur.format(monthTotal)}
          </p>
          <p className="text-xs text-gray-500">{monthInvoices.length} Rechnungen</p>
        </div>
        <Link href="/offene-posten" className="min-w-0 overflow-hidden rounded-xl border border-gray-200 bg-white p-5 shadow-sm hover:border-blue-300">
          <p className="text-xs font-medium uppercase tracking-wide text-gray-500">Offene Posten</p>
          <p className="mt-1 truncate text-2xl font-bold tabular-nums" title={eur.format(openSum)}>{eur.format(openSum)}</p>
          <p className="text-xs text-gray-500">{openInvoices.length} unbezahlte Rechnungen</p>
        </Link>
        <Link href="/reminders" className="min-w-0 overflow-hidden rounded-xl border border-gray-200 bg-white p-5 shadow-sm hover:border-red-300">
          <p className="text-xs font-medium uppercase tracking-wide text-gray-500">Überfällig</p>
          <p
            className={`mt-1 truncate text-2xl font-bold tabular-nums ${overdue.length > 0 ? "text-red-600" : ""}`}
            title={eur.format(overdueSum)}
          >
            {eur.format(overdueSum)}
          </p>
          <p className="text-xs text-gray-500">
            {overdue.length > 0 ? `${overdueAggregate._count._all} Rechnung(en) → Mahnwesen` : "Nichts überfällig"}
          </p>
        </Link>
        {canStock && <div className="min-w-0 overflow-hidden rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
          <p className="text-xs font-medium uppercase tracking-wide text-gray-500">Lager</p>
          <p className="mt-1 text-2xl font-bold tabular-nums">{itemCount}</p>
          <p className="text-xs text-gray-500">Artikel · {movementsToday} Bewegungen heute</p>
        </div>}
      </div>

      <Link
        href="/mail-monitoring"
        className={`mt-6 block rounded-xl border bg-white p-5 shadow-sm hover:border-blue-300 ${mailProblems > 0 ? "border-red-300" : "border-gray-200"}`}
      >
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="text-sm font-semibold">Mail-Monitoring</h2>
            <p className="text-xs text-gray-500">{mailTotal} Versandversuche in den letzten 30 Tagen</p>
          </div>
          <span className={`rounded-full border px-2.5 py-1 text-xs font-medium ${mailProblems > 0 ? "border-red-200 bg-red-50 text-red-700" : "border-green-200 bg-green-50 text-green-700"}`}>
            {mailProblems > 0 ? `${mailProblems} Problem${mailProblems === 1 ? "" : "e"}` : "Keine Versandprobleme"}
          </span>
        </div>
        {latestMailProblems.length > 0 && (
          <div className="mt-3 grid gap-2 lg:grid-cols-3">
            {latestMailProblems.map((event) => (
              <div key={event.id} className="min-w-0 rounded-lg bg-red-50 px-3 py-2 text-xs">
                <p className="truncate font-medium text-red-800">{event.recipient}</p>
                <p className="truncate text-red-700">{event.errorCategory ? MAIL_ERROR_LABELS[event.errorCategory] : "Versandproblem"}</p>
                <p className="text-red-500">{formatMailDate(event.createdAt)}</p>
              </div>
            ))}
          </div>
        )}
      </Link>

      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <section className="min-w-0 overflow-hidden rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
          <h2 className="text-sm font-semibold">Umsatz bis {monthFmt.format(new Date(year, lastMonth, 1))} {year}</h2>
          <p className="mb-4 text-xs text-gray-500">Netto, ohne stornierte Rechnungen</p>
          <div className="flex items-end gap-3">
            {months.map((m) => (
              <div key={m.key} className="flex min-w-0 flex-1 flex-col items-center gap-1" title={`${m.label}: ${eur.format(m.total)}`}>
                <span className="w-full truncate text-center text-[10px] tabular-nums text-gray-500">
                  {m.total > 0 ? eur.format(m.total).replace(",00", "") : ""}
                </span>
                <div
                  className="w-full max-w-10 rounded-t bg-blue-600"
                  style={{ height: `${Math.max(Math.round((m.total / maxMonth) * 120), m.total > 0 ? 4 : 1)}px` }}
                />
                <span className="text-xs text-gray-500">{m.label}</span>
              </div>
            ))}
          </div>
        </section>

        <section className="min-w-0 overflow-hidden rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
          <h2 className="text-sm font-semibold">Top-Kunden {year}</h2>
          <p className="mb-4 text-xs text-gray-500">Nettoumsatz im ausgewählten Jahr</p>
          {topCustomers.length === 0 ? (
            <p className="py-8 text-center text-sm text-gray-500">Noch keine Umsätze.</p>
          ) : (
            <div className="space-y-3">
              {topCustomers.map(([name, total]) => (
                <div key={name}>
                  <div className="mb-1 flex min-w-0 items-center justify-between text-sm">
                    <span className="min-w-0 truncate font-medium" title={name}>{name}</span>
                    <span className="ml-2 shrink-0 tabular-nums text-gray-500">{eur.format(total)}</span>
                  </div>
                  <div className="h-2 rounded-full bg-gray-100">
                    <div
                      className="h-2 rounded-full bg-blue-600"
                      style={{ width: `${Math.max((total / maxCustomer) * 100, 2)}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <section className="min-w-0 overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm">
          <div className="flex items-center justify-between border-b border-gray-200 px-5 py-3">
            <h2 className="text-sm font-semibold">Letzte Rechnungen</h2>
            <Link href="/invoices" className="text-xs text-blue-600 hover:underline">
              Alle anzeigen →
            </Link>
          </div>
          <table className="w-full table-fixed text-sm">
            <tbody>
              {latest.length === 0 && (
                <tr>
                  <td className="px-5 py-6 text-center text-gray-500">Noch keine Rechnungen.</td>
                </tr>
              )}
              {latest.map((inv) => {
                const badge = INVOICE_STATUS_LABELS[inv.status];
                return (
                  <tr key={inv.id} className="border-b border-gray-100 last:border-0 hover:bg-gray-50">
                    <td className="w-1/4 truncate px-5 py-2.5">
                      <Link href={`/invoices/${inv.id}`} className="font-medium hover:text-blue-700 hover:underline">
                        {inv.number ?? "(Entwurf)"}
                      </Link>
                      {inv.type === "CREDIT_NOTE" && (
                        <span className="ml-1.5 text-xs text-gray-400">Storno</span>
                      )}
                    </td>
                    <td className="truncate px-2 py-2.5 text-gray-500" title={inv.customerName}>{inv.customerName}</td>
                    <td className="w-1/4 truncate px-2 py-2.5 text-right tabular-nums" title={eur.format(Number(inv.grossTotal))}>{eur.format(Number(inv.grossTotal))}</td>
                    <td className="w-1/4 truncate px-5 py-2.5 text-right">
                      <span className={`inline-block rounded-full border px-2 py-0.5 text-xs font-medium ${badge.className}`}>
                        {badge.label}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>

        <section className="min-w-0 overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm">
          <div className="flex items-center justify-between border-b border-gray-200 px-5 py-3">
            <h2 className="text-sm font-semibold">Überfällige Rechnungen</h2>
            <Link href="/reminders" className="text-xs text-blue-600 hover:underline">
              Zum Mahnwesen →
            </Link>
          </div>
          <table className="w-full table-fixed text-sm">
            <tbody>
              {overdue.length === 0 && (
                <tr>
                  <td className="px-5 py-6 text-center text-gray-500">
                    Aktuell ist keine Rechnung überfällig. 🎉
                  </td>
                </tr>
              )}
              {overdue.map((inv) => (
                <tr key={inv.id} className="border-b border-gray-100 last:border-0 hover:bg-gray-50">
                  <td className="w-1/4 truncate px-5 py-2.5">
                    <Link href={`/invoices/${inv.id}`} className="font-medium hover:text-blue-700 hover:underline">
                      {inv.number}
                    </Link>
                  </td>
                  <td className="truncate px-2 py-2.5 text-gray-500" title={inv.customerName}>{inv.customerName}</td>
                  <td className="w-1/4 truncate px-2 py-2.5 text-right tabular-nums" title={eur.format(openAmount(inv))}>{eur.format(openAmount(inv))}</td>
                  <td className="w-1/4 truncate px-5 py-2.5 text-right text-xs font-medium text-red-600">
                    {daysOverdue(inv.dueDate)} Tage
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      </div>
    </div>
  );
}
