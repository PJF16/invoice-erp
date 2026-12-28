import Link from "next/link";
import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { hasModule } from "@/lib/permissions";
import { bankAccounts, bankOverview } from "@/lib/bank-overview";
import { bankFilterSchema } from "@/lib/validation";
import { prisma } from "@/lib/prisma";
import { eur, formatDate } from "@/lib/format";
import { BankRowAction, BankRules } from "@/components/bank-rules";

const input = "mt-1 block w-full min-w-0 rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900";
const statuses = {
  BOOKED: "Verbucht", UNBOOKED: "Nicht verbucht", OPEN: "Zu prüfen", EXCLUDED: "Automatisch ausgeschlossen", IGNORED: "Manuell ignoriert",
};
const badges: Record<string, string> = {
  BOOKED: "bg-green-50 text-green-800", OPEN: "bg-amber-50 text-amber-900",
  EXCLUDED: "bg-violet-50 text-violet-800", IGNORED: "bg-gray-100 text-gray-600", OUT: "bg-gray-100 text-gray-600",
};

export default async function AccountsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const session = await auth();
  if (!session?.user || !hasModule(session.user, "INVOICES")) redirect("/");
  const admin = session.user.role === "ADMIN";
  const parsed = bankFilterSchema.safeParse(await searchParams);
  if (!parsed.success) return <p>Bitte Filter und Zeitraum prüfen. <Link className="text-blue-700" href="/konten">Filter zurücksetzen</Link></p>;
  const filters = parsed.data;
  const [accounts, data, rules] = await Promise.all([
    bankAccounts(), bankOverview(filters),
    admin ? prisma.bankExclusionRule.findMany({ orderBy: { createdAt: "desc" } }) : [],
  ]);
  const labels = new Map(accounts.map((a) => [a.key, a.label]));
  const pages = Math.max(1, Math.ceil(data.total / data.pageSize));
  const pageLink = (page: number) => "/konten?" + new URLSearchParams({ ...filters, page: String(page) });
  return (
    <div className="mx-auto max-w-[100rem] space-y-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Kontoübersicht</h1>
          <p className="mt-1 text-sm text-gray-500">Importierte Umsätze aus open-banking.io und ELBA. Verbucht bedeutet einer Rechnung zugeordnet.</p>
        </div>
        <Link href="/bankabgleich" className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white">Zum Bankabgleich</Link>
      </header>
      {admin && <BankRules selected={filters.account} accounts={accounts} rules={rules} />}
      <form key={JSON.stringify(filters)} action="/konten" className="grid gap-3 rounded-xl border border-gray-200 bg-white p-4 text-xs font-medium text-gray-600 sm:grid-cols-2 lg:grid-cols-4">
        <label className="min-w-0">Konto<select name="account" className={input} defaultValue={filters.account}>
          <option value="">Alle Konten</option>
          {accounts.map((a) => <option key={a.key} value={a.key}>{a.label}</option>)}
        </select></label>
        <label>Status<select name="status" className={input} defaultValue={filters.status}>
          <option value="">Alle Umsätze</option>
          {Object.entries(statuses).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select></label>
        <label>Richtung<select name="direction" className={input} defaultValue={filters.direction}>
          <option value="">Ein- und Ausgänge</option><option value="IN">Eingänge</option><option value="OUT">Ausgänge</option>
        </select></label>
        <label>Suche<input className={input} name="q" maxLength={200} defaultValue={filters.q} placeholder="Name, IBAN, Text, Rechnung" /></label>
        <label>Von<input className={input} type="date" name="from" defaultValue={filters.from} /></label>
        <label>Bis<input className={input} type="date" name="to" defaultValue={filters.to} /></label>
        <div className="flex items-end gap-4 sm:col-span-2">
          <button className="rounded-lg bg-gray-900 px-4 py-2.5 text-sm text-white">Filtern</button>
          <Link className="py-2 text-sm text-blue-700" href="/konten">Zurücksetzen</Link>
        </div>
      </form>
      <div className="overflow-hidden rounded-xl border border-gray-200 bg-white">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 p-4 text-sm tabular-nums">
          <strong>{data.total} Umsätze</strong><span className="text-green-800">Eingänge {eur.format(data.incoming)}</span>
          <span>Ausgänge {eur.format(data.outgoing)}</span><strong>Differenz {eur.format(data.incoming + data.outgoing)}</strong>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-y border-gray-200 bg-gray-50 text-xs text-gray-600">
              <tr><th className="p-4">Buchung / Konto</th><th className="p-4">Gegenkonto / Verwendungszweck</th><th className="p-4 text-right">Betrag</th><th className="p-4">Status</th><th className="p-4">Aktion</th></tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {data.transactions.map((row) => (
                <tr key={row.id} className="align-top">
                  <td className="p-4">{formatDate(row.bookingDate)}
                    <div className="mt-1 max-w-56 break-words text-xs text-gray-500">{labels.get(row.accountKey)}</div>
                  </td>
                  <td className="min-w-56 max-w-lg break-words p-4">
                    <div className="font-medium">{row.counterpartyName || row.counterpartyIban || "—"}</div>
                    <div className="mt-1 text-gray-600">{row.paymentReference || row.description}</div>
                    <details className="mt-1 text-xs text-gray-500"><summary className="cursor-pointer">Details</summary>
                      {row.counterpartyIban}<p>{row.description}</p>Valuta {formatDate(row.valueDate)} · {row.source === "OPEN_BANKING" ? (row.csvFingerprint ? "open-banking.io · ursprünglich ELBA-CSV" : "open-banking.io") : "ELBA"}
                    </details>
                  </td>
                  <td className={"whitespace-nowrap p-4 text-right font-semibold tabular-nums " + (row.amount > 0 ? "text-green-800" : "")}>
                    {row.amount > 0 ? "+" : ""}{row.currency === "EUR" ? eur.format(row.amount) : row.amount + " " + row.currency}
                  </td>
                  <td className="p-4">
                    <span className={"inline-block rounded-lg px-2 py-1 text-xs font-medium " + badges[row.status]}>
                      {row.status === "OUT" ? "Ausgang" : statuses[row.status as keyof typeof statuses]}
                    </span>
                    {row.exclusionReason && <div className="mt-1 max-w-56 break-words text-xs text-gray-600">{row.exclusionReason}</div>}
                  </td>
                  <td className="p-4 text-sm">
                    {row.reviewReason ? <Link className="text-red-700 underline" href="/bankabgleich">Prüfung erforderlich</Link> : row.payment ? <Link className="text-blue-700" href={"/invoices/" + row.payment.invoice.id}>{row.payment.invoice.number}</Link>
                      : row.amount > 0 && <div className="flex flex-col items-start gap-2">
                        {!row.ignoredAt && row.currency === "EUR" && <Link className="text-blue-700" href={"/bankabgleich?transactionId=" + row.id}>Zuordnen</Link>}
                        <BankRowAction id={row.id} reopen={!!row.ignoredAt} />
                      </div>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!data.transactions.length && <p className="p-8 text-center text-sm text-gray-500">Keine Umsätze für diese Auswahl.</p>}
        </div>
        <div className="flex justify-end gap-5 border-t border-gray-100 p-4 text-sm">
          {data.page > 1 && <Link className="text-blue-700" href={pageLink(data.page - 1)}>Zurück</Link>}
          Seite {data.page} von {pages}
          {data.page < pages && <Link className="text-blue-700" href={pageLink(data.page + 1)}>Weiter</Link>}
        </div>
      </div>
    </div>
  );
}
