import { invoiceBadge } from "@/lib/invoice-status";
import { InvoiceRecipientEditor } from "@/components/invoice-recipient";
import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { eur, formatDate, formatTaxRate } from "@/lib/format";
import { TAX_NOTES, TAX_TREATMENT_LABELS } from "@/lib/invoices";
import { businessDay } from "@/lib/dates";
import { skontoDeadline } from "@/lib/payments";
import { InvoiceActions } from "@/components/invoice-actions";
import { InvoicePayments } from "@/components/invoice-payments";
import { EU_COUNTRY_CODES, SUPPLY_KIND_LABELS } from "@/lib/tax-rules";
import { InvoiceEvidences } from "@/components/invoice-evidences";
import { RECURRING_DELIVERY_LABELS } from "@/lib/recurring-delivery-labels";

export const dynamic = "force-dynamic";

export default async function InvoiceDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const record = await prisma.invoice.findUnique({
    where: { id },
    include: {
      lines: { orderBy: { position: "asc" } },
      customer: true,
      recipientHistory: { orderBy: { revision: "desc" } },
      payments: { orderBy: { date: "asc" } },
      recurringInvoice: { select: { id: true, name: true } },
      sourceOffer: { select: { id: true, number: true } },
      relatedInvoice: { select: { id: true, number: true } },
      stornoInvoices: { select: { id: true, number: true } },
      vatVerification: true,
      evidences: {
        where: { deletedAt: null },
        orderBy: { createdAt: "desc" },
        select: { id: true, type: true, fileName: true, size: true, note: true, createdAt: true },
      },
    },
  });
  if (!record) notFound();
  const invoice = record.stornoInvoices.length ? { ...record, status: "CANCELED" as const } : record;

  const showPayments =
    invoice.type === "INVOICE" && invoice.status !== "DRAFT" && invoice.status !== "CANCELED";
  const deadline = skontoDeadline(invoice);

  const badge = invoiceBadge(invoice);
  const draft = invoice.status === "DRAFT";
  const customerName = draft ? invoice.customer.name : invoice.customerName;
  const customerUid = draft ? invoice.customer.uid : invoice.customerUid;
  const customerAddress = draft
    ? [invoice.customer.street, `${invoice.customer.zip} ${invoice.customer.city}`.trim(), invoice.customer.country]
        .filter(Boolean).join("\n")
    : invoice.customerAddress;
  const hasThirdCountryServiceExportMismatch =
    invoice.status !== "DRAFT" &&
    invoice.taxTreatment === "EXPORT" &&
    invoice.customer.customerType === "BUSINESS" &&
    invoice.customer.countryCode !== "AT" &&
    !EU_COUNTRY_CODES.has(invoice.customer.countryCode) &&
    invoice.lines.some((line) => line.supplyKind === "SERVICE" || line.supplyKind === "ELECTRONIC_SERVICE");

  return (
    <div className="mx-auto max-w-4xl">
      <Link href="/invoices" className="text-sm text-gray-500 hover:text-gray-900">
        ← Zurück zu den Rechnungen
      </Link>
      <div className="mt-2 mb-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="text-2xl font-semibold">
              {invoice.type === "CREDIT_NOTE" ? "Stornorechnung" : "Rechnung"} {invoice.number ?? "(Entwurf)"}
            </h1>
            <span className={`inline-block rounded-full border px-2.5 py-0.5 text-xs font-medium ${badge.className}`}>
              {badge.label}
            </span>
          </div>
          <p className="mt-1 text-sm text-gray-500">
            {customerName} · {formatDate(invoice.issueDate)} · fällig {formatDate(invoice.dueDate)}
            {invoice.status !== "CANCELED" && invoice.sentAt && <> · versendet {formatDate(invoice.sentAt)}</>}
            {invoice.paidAt && <> · bezahlt {formatDate(invoice.paidAt)}</>}
          </p>
          {invoice.recurringInvoice && (
            <p className="mt-1 text-xs text-gray-400">
              Automatisch erzeugt aus Vorlage{" "}
              <Link href={`/recurring/${invoice.recurringInvoice.id}`} className="text-blue-600 hover:underline">
                „{invoice.recurringInvoice.name}“
              </Link>
            </p>
          )}
          {invoice.sourceOffer && (
            <p className="mt-1 text-xs text-violet-700">
              Erstellt aus <Link href={`/offers/${invoice.sourceOffer.id}`} className="hover:underline">Angebot {invoice.sourceOffer.number}</Link>
            </p>
          )}
          {invoice.relatedInvoice && (
            <p className="mt-1 text-sm text-gray-500">
              Storno zu{" "}
              <Link href={`/invoices/${invoice.relatedInvoice.id}`} className="text-blue-600 hover:underline">
                Rechnung {invoice.relatedInvoice.number}
              </Link>
            </p>
          )}
          {invoice.stornoInvoices.length > 0 && (
            <p className="mt-1 text-sm text-gray-500">
              Storniert durch{" "}
              <Link href={`/invoices/${invoice.stornoInvoices[0].id}`} className="text-blue-600 hover:underline">
                Stornorechnung {invoice.stornoInvoices[0].number}
              </Link>
            </p>
          )}
        </div>
        <InvoiceActions
          invoice={{
            id: invoice.id,
            status: invoice.status,
            type: invoice.type,
            number: invoice.number,
            customerEmail: invoice.customer.email,
            recurringDeliveryState: invoice.recurringDeliveryState,
          }}
        />
      </div>

      {invoice.status !== "CANCELED" && invoice.recurringDeliveryState && (
        <div className={`mb-6 rounded-xl border px-4 py-3 text-sm ${RECURRING_DELIVERY_LABELS[invoice.recurringDeliveryState].className}`}>
          <p className="font-semibold">Automatischer E-Mail-Versand: {RECURRING_DELIVERY_LABELS[invoice.recurringDeliveryState].label}</p>
          {invoice.recurringDeliveryState === "FAILED" && (
            <p className="mt-1">Der Versand wird {invoice.recurringDeliveryRetryAt ? `ab ${new Intl.DateTimeFormat("de-AT", { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Vienna" }).format(invoice.recurringDeliveryRetryAt)}` : "bei der nächsten Scheduler-Ausführung"} erneut versucht. {invoice.recurringDeliveryError}</p>
          )}
          {invoice.recurringDeliveryState === "REVIEW" && (
            <p className="mt-1">{invoice.recurringDeliveryError} Prüfe zuerst das <Link href="/mail-monitoring" className="font-medium underline">Mail-Monitoring</Link>; sende die Rechnung danach bei Bedarf manuell.</p>
          )}
        </div>
      )}

      {hasThirdCountryServiceExportMismatch && (
        <div className="mb-6 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          Dieser finalisierte Beleg verwendet den Hinweis „Ausfuhrlieferung“ für eine Drittlandsdienstleistung.
          Bitte steuerlich prüfen und erforderlichenfalls stornieren und mit der Behandlung „B2B-Dienstleistung Drittland“ neu ausstellen.
        </div>
      )}

      <div className="grid gap-6 md:grid-cols-2">
        <section className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
          <h2 className="mb-2 text-sm font-semibold">Empfänger</h2>
          <p className="text-sm font-medium">{customerName}</p>
          <p className="text-sm whitespace-pre-line text-gray-500">{customerAddress}</p>
          {customerUid && <p className="mt-1 text-sm text-gray-500">UID: {customerUid}</p>}
          {draft && <Link href="/customers" className="mt-3 inline-block text-sm text-blue-600 hover:underline">Kundendaten bearbeiten</Link>}
          {showPayments && invoice.number && (
            <InvoiceRecipientEditor key={invoice.recipientRevision} id={id} revision={invoice.recipientRevision}
              name={customerName} address={customerAddress} uid={customerUid} currentUid={invoice.customer.uid} />
          )}
          {invoice.recipientHistory.length > 0 && (
            <details className="mt-3 text-xs text-gray-600">
              <summary className="cursor-pointer">Frühere Empfängerdaten ({invoice.recipientHistory.length})</summary>
              {invoice.recipientHistory.map(entry => (
                <div key={entry.revision} className="mt-2 border-t border-gray-200 pt-2">
                  <p className="font-medium">Vor Berichtigung {entry.revision + 1} vom {formatDate(entry.changedAt)}</p>
                  <p>{entry.customerName}</p>
                  <p className="whitespace-pre-line">{entry.customerAddress}</p>
                  <p>UID: {entry.customerUid || "–"}</p>
                </div>
              ))}
            </details>
          )}
        </section>
        <section className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
          <h2 className="mb-2 text-sm font-semibold">Steuer &amp; Zeitraum</h2>
          <p className="text-sm">{TAX_TREATMENT_LABELS[invoice.taxTreatment]}</p>
          {invoice.taxTreatment !== "STANDARD" && (
            <p className="mt-1 text-xs text-gray-500">{TAX_NOTES[invoice.taxTreatment]}</p>
          )}
          {invoice.servicePeriodStart && invoice.servicePeriodEnd && (
            <p className="mt-2 text-sm text-gray-500">
              Leistungszeitraum: {formatDate(invoice.servicePeriodStart)} – {formatDate(invoice.servicePeriodEnd)}
            </p>
          )}
          {invoice.deliveryDate && (
            <p className="mt-2 text-sm text-gray-500">Lieferdatum: {formatDate(invoice.deliveryDate)}</p>
          )}
          {invoice.taxDecisionReason && (
            <p className="mt-2 rounded-lg bg-blue-50 px-2 py-1.5 text-xs text-blue-900">{invoice.taxDecisionReason}</p>
          )}
          {invoice.vatVerification && (
            <p className={`mt-2 text-xs ${invoice.vatVerification.status === "VALID" ? "text-green-700" : "text-amber-700"}`}>
              UID-Prüfung vom {formatDate(invoice.vatVerification.checkedAt)}: {invoice.vatVerification.status === "VALID" ? "gültig" : "nicht bestätigt"}
            </p>
          )}
          {invoice.uidCheckOverrideReason && (
            <p className="mt-1 text-xs text-amber-700">UID-Warnung bestätigt: {invoice.uidCheckOverrideReason}</p>
          )}
        </section>
      </div>

      <section className="mt-6 overflow-x-auto rounded-xl border border-gray-200 bg-white shadow-sm">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-gray-200 text-left text-xs uppercase tracking-wide text-gray-500">
              <th className="px-4 py-3">Pos</th>
              <th className="px-4 py-3">Bezeichnung</th>
              <th className="px-4 py-3 text-right">Menge</th>
              <th className="px-4 py-3 text-right">Einzelpreis</th>
              <th className="px-4 py-3 text-right">USt</th>
              <th className="px-4 py-3 text-right">Netto</th>
            </tr>
          </thead>
          <tbody>
            {invoice.lines.map((line) => (
              <tr key={line.id} className="border-b border-gray-100 last:border-0">
                <td className="px-4 py-3 text-gray-500">{line.position}</td>
                <td className="px-4 py-3 font-medium">
                  <div className="whitespace-pre-line">{line.description}</div>
                  <div className="mt-1 text-xs font-normal text-gray-400">{SUPPLY_KIND_LABELS[line.supplyKind]}</div>
                </td>
                <td className="px-4 py-3 text-right tabular-nums">
                  {Number(line.quantity)} {line.unit}
                </td>
                <td className="px-4 py-3 text-right tabular-nums">{eur.format(Number(line.unitPrice))}</td>
                <td className="px-4 py-3 text-right tabular-nums">
                  {formatTaxRate(line.taxRate, invoice.taxTreatment)}
                </td>
                <td className="px-4 py-3 text-right font-semibold tabular-nums">{eur.format(Number(line.lineNet))}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t border-gray-200 text-sm">
              <td colSpan={5} className="px-4 py-2 text-right text-gray-500">
                Netto
              </td>
              <td className="px-4 py-2 text-right font-semibold tabular-nums">{eur.format(Number(invoice.netTotal))}</td>
            </tr>
            <tr className="text-sm">
              <td colSpan={5} className="px-4 py-2 text-right text-gray-500">
                USt
              </td>
              <td className="px-4 py-2 text-right font-semibold tabular-nums">
                {invoice.taxTreatment === "STANDARD" ? eur.format(Number(invoice.taxTotal)) : "–"}
              </td>
            </tr>
            <tr className="text-base">
              <td colSpan={5} className="px-4 py-3 text-right font-semibold">
                Brutto
              </td>
              <td className="px-4 py-3 text-right font-bold tabular-nums">{eur.format(Number(invoice.grossTotal))}</td>
            </tr>
          </tfoot>
        </table>
      </section>

      {showPayments && (
        <InvoicePayments
          key={invoice.paidTotal.toString() + "/" + invoice.skontoGranted.toString()}
          invoiceId={invoice.id}
          grossTotal={Number(invoice.grossTotal)}
          paidTotal={Number(invoice.paidTotal)}
          skontoGranted={Number(invoice.skontoGranted)}
          skontoPercent={invoice.skontoPercent}
          issueDay={businessDay(invoice.issueDate).toISOString().slice(0, 10)}
          skontoDeadline={deadline ? deadline.toISOString() : null}
          status={invoice.status}
          payments={invoice.payments.map((p) => ({
            id: p.id,
            amount: Number(p.amount),
            date: p.date.toISOString(),
            method: p.method,
            reference: p.reference,
            note: p.note,
          }))}
        />
      )}

      <InvoiceEvidences
        invoiceId={invoice.id}
        evidences={invoice.evidences.map((evidence) => ({ ...evidence, createdAt: evidence.createdAt.toISOString() }))}
      />

      {invoice.notes && (
        <section className="mt-6 rounded-xl border border-gray-200 bg-white p-5 text-sm text-gray-600 shadow-sm">
          {invoice.notes}
        </section>
      )}
    </div>
  );
}
