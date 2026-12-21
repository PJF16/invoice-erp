import { bankingSource } from "@/lib/open-banking";
import { bankDay } from "@/lib/bank-schedule";
import { hasInvoiceReference, payerName } from "@/lib/bank-reconciliation";
import { openAmount } from "@/lib/payments";
import { prisma } from "@/lib/prisma";
import { ApiError } from "@/lib/api-helpers";
import { getSettings, isSmtpConfigured } from "@/lib/settings";
import { renderInvoicePdf } from "@/lib/invoice-pdf";
import { sendMonitoredMail, fillMailTemplate } from "@/lib/mail-transport";

const eur = new Intl.NumberFormat("de-AT", { style: "currency", currency: "EUR" });
const dateFmt = new Intl.DateTimeFormat("de-AT", { dateStyle: "medium" });

export function startOfToday() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
}

export function daysOverdue(dueDate: Date) {
  return Math.max(0, Math.floor((startOfToday().getTime() - dueDate.getTime()) / 86_400_000));
}

/** Überfällige Rechnungen: finalisiert, unbezahlt, Fälligkeit überschritten. */
export function overdueWhere() {
  return {
    type: "INVOICE" as const,
    status: { in: ["OPEN", "SENT"] as ("OPEN" | "SENT")[] },
    dueDate: { lt: startOfToday() },
  };
}

/** Versendet eine Zahlungserinnerung mit Rechnungs-PDF und zählt die Mahnstufe hoch. */
export async function sendReminderEmail(invoiceId: string) {
  const invoice = await prisma.invoice.findUnique({
    where: { id: invoiceId },
    include: { lines: { orderBy: { position: "asc" } }, customer: true },
  });
  if (!invoice) throw new ApiError(404, "Rechnung nicht gefunden");
  if (invoice.type !== "INVOICE" || !invoice.number) {
    throw new ApiError(400, "Nur finalisierte Rechnungen können gemahnt werden");
  }
  if (invoice.status === "PAID" || invoice.status === "CANCELED") {
    throw new ApiError(400, "Rechnung ist bereits bezahlt bzw. storniert");
  }
  if (!invoice.customer.email) {
    throw new ApiError(400, `Kunde „${invoice.customer.name}" hat keine E-Mail-Adresse`);
  }

  const settings = await getSettings();
  const pdf = await renderInvoicePdf(invoice, settings);
  const vars = {
    nummer: invoice.number,
    kunde: invoice.customerName || invoice.customer.name,
    datum: dateFmt.format(invoice.issueDate),
    betrag: eur.format(Math.max(0, openAmount(invoice))),
    tage: String(daysOverdue(invoice.dueDate)),
  };

  const subject = fillMailTemplate(settings.reminderSubject, vars);
  await sendMonitoredMail({
    kind: "REMINDER",
    recipient: invoice.customer.email,
    subject,
    invoiceId: invoice.id,
  }, {
    to: invoice.customer.email,
    subject,
    text: fillMailTemplate(settings.reminderBody, vars),
    attachments: [
      {
        filename: `Rechnung_${invoice.number.replace(/[^\w-]/g, "_")}.pdf`,
        content: pdf,
        contentType: "application/pdf",
      },
    ],
  });

  return prisma.invoice.update({
    where: { id: invoiceId },
    data: { reminderCount: { increment: 1 }, lastReminderAt: new Date() },
  });
}

export async function reminderBankCheck(now = new Date()) {
  if (await bankingSource() !== "NONE") {
    const run = await prisma.bankReconciliationRun.findUnique({ where: { id: "singleton" } });
    if (!run?.finishedAt || run.claimedAt || run.error || run.completedDay?.getTime() !== Date.parse(bankDay(now))) return null;
  }
  const pending = await prisma.bankTransaction.findMany({
    where: { OR: [
      { reviewReason: { not: null } },
      { amount: { gt: 0 }, payment: null, ignoredAt: null, currency: "EUR" },
    ] },
    select: { description: true, reviewInvoiceIds: true, counterpartyName: true, amount: true },
  });
  return (invoice: { id: string; number: string | null; customerName: string | null }) => !pending.some((row) =>
    row.reviewInvoiceIds.includes(invoice.id) ||
    (invoice.number && (hasInvoiceReference(row.description, invoice.number) ||
      hasInvoiceReference(row.description, invoice.number.replace(/([-/ ])0+(?=[1-9]\d*$)/, "$1")))) ||
    (Number(row.amount) > 0 && row.counterpartyName && invoice.customerName &&
      payerName(row.counterpartyName) === payerName(invoice.customerName)));
}

/**
 * Automatische Zahlungserinnerungen (Scheduler): frühestens `reminderDays` Tage
 * nach Fälligkeit, danach im selben Abstand erneut, maximal `maxReminders` Mal.
 * Nur aktiv, wenn in den Einstellungen eingeschaltet und SMTP konfiguriert ist.
 */
export async function runAutoReminders() {
  const settings = await getSettings();
  if (!settings.autoReminders || !(await isSmtpConfigured(settings))) return { sent: 0 };

  const mayRemind = await reminderBankCheck();
  if (!mayRemind) return { sent: 0 };
  const threshold = new Date(startOfToday().getTime() - settings.reminderDays * 86_400_000);
  const candidates = await prisma.invoice.findMany({
    where: {
      ...overdueWhere(),
      dueDate: { lt: threshold },
      reminderCount: { lt: settings.maxReminders },
      customer: { email: { not: null } },
      OR: [{ lastReminderAt: null }, { lastReminderAt: { lt: threshold } }],
    },
  });

  let sent = 0;
  for (const invoice of candidates) {
    if (!mayRemind(invoice)) continue;
    // lastReminderAt muss zusätzlich reminderDays zurückliegen (threshold bezieht sich auf dueDate)
    if (
      invoice.lastReminderAt &&
      startOfToday().getTime() - invoice.lastReminderAt.getTime() < settings.reminderDays * 86_400_000
    ) {
      continue;
    }
    try {
      await sendReminderEmail(invoice.id);
      sent++;
    } catch (e) {
      console.error(`Zahlungserinnerung für ${invoice.number} fehlgeschlagen:`, e);
    }
  }
  return { sent };
}
