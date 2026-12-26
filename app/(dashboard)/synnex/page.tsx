import Link from "next/link";
import { redirect } from "next/navigation";
import { requirePageModule } from "@/lib/require-page-module";
import { prisma } from "@/lib/prisma";
import { eligibility, intervalFor, reconciliation } from "@/lib/synnex";
import { configured, demo } from "@/lib/synnex-import";
import { eur, formatDate, INTERVAL_LABELS } from "@/lib/format";
import { businessDay } from "@/lib/dates";
import { SynnexForm } from "@/components/synnex-form";

const field = "mt-1 block w-full rounded-lg border border-gray-300 bg-white px-2 py-2 text-sm";
export default async function SynnexPage() {
  const session = await requirePageModule("INVOICES");
  if (session.user.role !== "ADMIN") redirect("/");
  const today = businessDay();
  const [{ subscriptions, groups }, customers, products] = await Promise.all([
    reconciliation(prisma, today),
    prisma.customer.findMany({
      select: { id: true, name: true, customerNumber: true },
      orderBy: { name: "asc" },
    }),
    prisma.softwareItem.findMany({
      where: { active: true, catalogType: "SOFTWARE" },
      select: { id: true, name: true, unitPrice: true },
      orderBy: { name: "asc" },
    }),
  ]);
  const valid = groups.filter((g) => !g.warning);
  const revenue = valid.reduce((s, g) => s + g.revenue, 0);
  const profit = valid.filter((g) => g.cost != null).reduce((s, g) => s + g.revenue - g.cost!, 0);
  const missing = subscriptions.filter((r) => eligibility(r, today)).length;
  const latest = subscriptions.find((s) => s.present)?.importedAt;
  const cards = [
    ["Lizenzen ohne aktive Vorlage", valid.reduce((s, g) => s + Math.max(0, g.quantity - g.planned), 0)],
    ["Geplanter Umsatz / Monat", eur.format(revenue)],
    ["Rohertrag / Monat", eur.format(profit)],
    [
      "Abos außerhalb der Auswertung",
      missing + groups.filter((g) => g.warning).reduce((s, g) => s + g.rows.length, 0),
    ],
  ];
  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <header className="flex flex-wrap justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">TD SYNNEX</h1>
          <p className="text-sm text-gray-600">
            StreamOne Ion · {demo ? "Testdaten · " : ""}
            {latest
              ? `Import vom ${latest.toLocaleString("de-AT", { timeZone: "Europe/Vienna" })}`
              : "Noch kein aktueller Import"}
          </p>
        </div>
        {configured ? (
          <SynnexForm
            payload={{ action: "sync" }}
            label={demo ? "Demo-Abos aktualisieren" : "Abos importieren"}
          />
        ) : (
          <p className="text-sm">Für den Import SYNNEX_ACCOUNT_ID und SYNNEX_ACCESS_TOKEN konfigurieren.</p>
        )}
      </header>
      <section>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {cards.map(([label, value]) => (
            <div key={label} className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm">
              <p className="text-sm text-gray-600">{label}</p>
              <p className="mt-2 text-2xl font-semibold tabular-nums">{value}</p>
            </div>
          ))}
        </div>
        <p className="mt-2 text-xs text-gray-600">
          Nettowerte aus aktiven Vorlagen inklusive Preisänderungen und Rabatten. Rohertrag nur für Gruppen
          mit vollständigen Einkaufspreisen ({valid.filter((g) => g.cost != null).length} von {valid.length}).
        </p>
      </section>
      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Abrechnungsabgleich</h2>
        <p className="text-sm text-gray-600">
          Je Kunde und Softwareartikel. Belege zählen für den heutigen Leistungszeitraum, ohne Zeitraum ab
          Monatsbeginn. Freitextpositionen werden nicht zugeordnet. Vor dem Erstellen bitte Mengen und
          Zeitraum prüfen.
        </p>
        {!groups.length && <p>Abos importieren und unten Kunden und Softwareartikel zuordnen.</p>}
        {groups.map((g) => {
          const { action: a } = g;
          const diff = g.quantity - g.planned;
          return (
            <article key={a.id} className="rounded-xl border border-gray-200 bg-white p-4 text-sm shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-semibold">
                  {customers.find((c) => c.id === a.customerId)?.name} · {g.product.name}
                </h3>
                <span
                  className={`rounded-md px-2 py-1 font-medium ${g.warning || diff ? "bg-amber-50 text-amber-900" : "bg-green-50 text-green-800"}`}
                >
                  {g.warning ||
                    (diff > 0
                      ? `${diff} nicht eingeplant`
                      : diff < 0
                        ? `${-diff} zu viel eingeplant`
                        : "Vorlage passt")}
                </span>
              </div>
              <p className="mt-2">
                {INTERVAL_LABELS[a.interval]} · {g.quantity} eingekauft · {g.planned} eingeplant ·{" "}
                {g.invoiced} verrechnet · {g.pending} im Entwurf
              </p>
              {g.invoiced + g.pending < g.quantity && (
                <p className="mt-1 text-amber-800">
                  {g.quantity - g.invoiced - g.pending} ohne aktuellen Beleg oder Entwurf
                </p>
              )}
              {g.invoiced + g.pending > g.quantity && (
                <p className="mt-1 text-red-700">
                  {g.invoiced + g.pending - g.quantity} mehr auf Belegen als eingekauft
                </p>
              )}
              {!g.warning && (
                <p className="mt-1 text-gray-600">
                  Listenpreis {eur.format(Number(g.product.unitPrice))} je Lizenz · Monatlicher Umsatz{" "}
                  {eur.format(g.revenue)} · Einkauf {g.cost == null ? "offen" : eur.format(g.cost)} ·
                  Rohertrag {g.cost == null ? "offen" : eur.format(g.revenue - g.cost)}
                </p>
              )}
              <div className="mt-3 flex flex-wrap items-center gap-3">
                {g.templates.map((t) => (
                  <Link
                    className="text-blue-700 underline"
                    key={t.id}
                    href={`/recurring/${t.recurringInvoice.id}`}
                  >
                    {t.recurringInvoice.name} ({Number(t.quantity)}
                    {!t.recurringInvoice.active ? ", inaktiv" : ""})
                  </Link>
                ))}
                {g.billed.map((b, i) => (
                  <Link className="text-blue-700 underline" key={i} href={`/invoices/${b.invoice.id}`}>
                    {b.invoice.number ?? "Entwurf"} ({Number(b.quantity)})
                  </Link>
                ))}
                {g.templateQuantity > 0 && Number.isInteger(g.templateQuantity) && (
                  <SynnexForm
                    payload={{ ...a, action: "template", quantity: g.templateQuantity }}
                    label={`Inaktive Vorlage für ${g.templateQuantity} erstellen`}
                  />
                )}
                {g.draftQuantity > 0 && Number.isInteger(g.draftQuantity) && (
                  <SynnexForm
                    payload={{ ...a, action: "draft", quantity: g.draftQuantity }}
                    label={`Rechnungsentwurf für ${g.draftQuantity} erstellen`}
                  />
                )}
              </div>
            </article>
          );
        })}
        <p className="text-xs text-gray-600">
          Entwürfe beginnen heute und decken ein Intervall ab. Neue Vorlagen sind inaktiv und der automatische
          Versand ist ausgeschaltet. Bei bestehenden Entwürfen vor Aktivierung den Starttermin anpassen.
        </p>
      </section>
      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Abos und Zuordnungen</h2>
        <p className="text-sm text-gray-600">
          Einkauf und Katalogpreis jeweils netto je Lizenz für das angezeigte Intervall. Den Kostenwert aus
          StreamOne vor Übernahme auf Einheit und Währung prüfen.
        </p>
        {subscriptions.map((r) => {
          const reason = eligibility(r, today),
            interval = intervalFor(r.cycle);
          return (
            <details
              key={r.id}
              className="rounded-xl border border-gray-200 bg-white p-4 text-sm"
              open={reason === "Zuordnung fehlt"}
            >
              <summary className="cursor-pointer">
                <strong>{r.customerName}</strong> · {r.quantity} × {r.product} ·{" "}
                {interval ? INTERVAL_LABELS[interval] : r.cycle}{" "}
                <span className={reason ? "text-amber-800" : "text-gray-500"}>
                  {" "}
                  ·{" "}
                  {reason ??
                    (r.purchasePrice == null ? "Einkauf offen" : eur.format(Number(r.purchasePrice)))}
                </span>
              </summary>
              <p className="my-3 text-gray-600">
                Abo {r.externalId} · SKU {r.sku || "–"} · Laufzeit {r.term || "–"} · Ende{" "}
                {r.ends ? formatDate(r.ends) : "–"} · Verlängerung{" "}
                {r.renew === null ? "unbekannt" : r.renew ? "automatisch" : "aus"} · Kosten laut StreamOne{" "}
                {r.reportedCost || "–"}
              </p>
              {r.present && (
                <SynnexForm
                  key={r.updatedAt.toISOString()}
                  payload={{ action: "map", id: r.id, version: r.updatedAt.toISOString() }}
                  label="Speichern"
                >
                  <label className="min-w-0 flex-auto">
                    Kunde
                    <select name="customerId" defaultValue={r.customerId ?? ""} className={field}>
                      <option value="">Nicht zugeordnet</option>
                      {customers.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name} {c.customerNumber}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="min-w-0 flex-auto">
                    Softwareartikel
                    <select name="softwareItemId" defaultValue={r.softwareItemId ?? ""} className={field}>
                      <option value="">Nicht zugeordnet</option>
                      {products.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name} · {eur.format(Number(p.unitPrice))}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Einkauf je Lizenz (€)
                    <input
                      name="purchasePrice"
                      type="number"
                      step="0.01"
                      min="0"
                      max="99999999.99"
                      defaultValue={r.purchasePrice?.toString() ?? ""}
                      className={field}
                    />
                  </label>
                </SynnexForm>
              )}
            </details>
          );
        })}
      </section>
    </div>
  );
}
