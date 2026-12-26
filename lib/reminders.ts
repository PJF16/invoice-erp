import { bankingSource } from "@/lib/open-banking";
import { bankDay } from "@/lib/bank-schedule";
import { addDays, businessDay } from "@/lib/dates";
import { lockInvoice } from "@/lib/locks";
import { hasInvoiceReference, payerName } from "@/lib/bank-reconciliation";
import { openAmount } from "@/lib/payments";
import { prisma } from "@/lib/prisma";
import { ApiError } from "@/lib/api-helpers";
import { getSettings, isSmtpConfigured } from "@/lib/settings";
import { renderInvoicePdf } from "@/lib/invoice-pdf";
import { sendMonitoredMail, fillMailTemplate } from "@/lib/mail-transport";

const eur = new Intl.NumberFormat("de-AT", { style: "currency", currency: "EUR" });
const dateFmt = new Intl.DateTimeFormat("de-AT", { dateStyle: "medium" });

const viennaHour = new Intl.DateTimeFormat("de-AT", {
  timeZone: "Europe/Vienna", hour: "2-digit", hourCycle: "h23",
});

export function startOfToday(now = new Date()) {
  // Um 00:00 UTC gilt in Wien noch der Offset der lokalen Mitternacht.
  const day = businessDay(now);
  return new Date(day.getTime() - Number(viennaHour.formatToParts(day).find((part) => part.type === "hour")!.value) * 3_600_000);
}

export function daysOverdue(dueDate: Date, now = new Date()) {
  return Math.max(0, (businessDay(now).getTime() - businessDay(dueDate).getTime()) / 86_400_000);
}

/** Überfällige Rechnungen: finalisiert, unbezahlt, Fälligkeit überschritten. */
export function overdueWhere() {
  return {
    type: "INVOICE" as const,
    status: { in: ["OPEN", "SENT"] as ("OPEN" | "SENT")[] },
    grossTotal: { gt: 0 },
    dueDate: { lt: startOfToday() },
  };
}

/** Versendet eine Zahlungserinnerung mit Rechnungs-PDF und zählt die Mahnstufe hoch. */
export async function sendReminderEmail(invoiceId: string, expectedCount?: number) {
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
  if (daysOverdue(invoice.dueDate) === 0 || openAmount(invoice) <= 0) {
    throw new ApiError(400, "Nur überfällige Rechnungen mit offenem Betrag können gemahnt werden");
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
  const recipient = invoice.customer.email;
  // PDF vorab erzeugen. Danach unter der Rechnungssperre den Stand erneut
  // prüfen und den Versand dauerhaft reservieren, bevor SMTP aufgerufen wird.
  const reservedReminder = await prisma.$transaction(async (tx) => {
    await lockInvoice(tx, invoiceId);
    const current = await tx.invoice.findUniqueOrThrow({ where: { id: invoiceId }, include: { customer: true } });
    if (!["OPEN", "SENT"].includes(current.status) || current.reminderCount !== invoice.reminderCount ||
        current.customer.email !== recipient || openAmount(current) !== openAmount(invoice) ||
        current.recipientRevision !== invoice.recipientRevision) {
      throw new ApiError(409, "Die Rechnung wurde zwischenzeitlich geändert");
    }
    const now = new Date();
    if (current.lastReminderAt && daysOverdue(current.lastReminderAt, now) === 0) {
      throw new ApiError(409, "Heute wurde bereits eine Erinnerung versendet");
    }
    if (expectedCount !== undefined) {
      const config = await getSettings(tx);
      if (!config.autoReminders || current.reminderCount !== expectedCount || current.reminderCount >= config.maxReminders ||
          daysOverdue(current.dueDate, now) < config.reminderDays ||
          (current.lastReminderAt && daysOverdue(current.lastReminderAt, now) < config.reminderDays)) {
        throw new ApiError(409, "Die automatische Mahnung ist nicht mehr fällig");
      }
    }
    const stage = current.reminderCount + 1;
    const existing = await tx.mailEvent.findUnique({ where: { invoiceId_reminderStage: { invoiceId, reminderStage: stage } } });
    if (existing) throw new ApiError(409, "Versand läuft oder ist ungeklärt. Bitte das Versandprotokoll prüfen.");
    const event = await tx.mailEvent.create({
      data: { kind: "REMINDER", invoiceId, recipient, subject, reminderStage: stage },
    });
    return { id: event.id, stage };
  });
  await sendMonitoredMail({
    reservedReminder,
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

  return prisma.invoice.findUniqueOrThrow({ where: { id: invoiceId } });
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
  const threshold = startOfToday(addDays(businessDay(), 1 - settings.reminderDays));
  const candidates = await prisma.invoice.findMany({
    where: {
      ...overdueWhere(),
      dueDate: { lt: threshold },
      reminderCount: { lt: settings.maxReminders },
      customer: { email: { not: null } },
      mailEvents: { none: { kind: "REMINDER", reminderStage: { not: null }, status: { in: ["PENDING", "FAILED", "PARTIALLY_REJECTED"] } } },
      OR: [{ lastReminderAt: null }, { lastReminderAt: { lt: threshold } }],
    },
  });

  let sent = 0;
  for (const invoice of candidates) {
    if (!mayRemind(invoice)) continue;
    if (daysOverdue(invoice.dueDate) < settings.reminderDays ||
        (invoice.lastReminderAt && daysOverdue(invoice.lastReminderAt) < settings.reminderDays)) continue;
    try {
      await sendReminderEmail(invoice.id, invoice.reminderCount);
      sent++;
    } catch (e) {
      console.error(`Zahlungserinnerung für ${invoice.number} fehlgeschlagen:`, e);
    }
  }
  return { sent };
}

/** Eine unterbrochene Zustellung erst nach Abgleich mit dem Mailserver klären. */
export function canReviewReminder(event: { status: string; createdAt: Date }) {
  return event.status === "FAILED" || event.status === "PARTIALLY_REJECTED" ||
    (event.status === "PENDING" && Date.now() - event.createdAt.getTime() >= 15 * 60_000);
}

export async function reviewReminder(invoiceId: string, eventId: string, accepted: boolean, userId: string) {
  return prisma.$transaction(async (tx) => {
    await lockInvoice(tx, invoiceId);
    const invoice = await tx.invoice.findUniqueOrThrow({ where: { id: invoiceId } });
    const stage = invoice.reminderCount + 1;
    const event = await tx.mailEvent.findFirst({ where: { id: eventId, invoiceId, kind: "REMINDER", reminderStage: stage } });
    if (!event || !canReviewReminder(event)) throw new ApiError(409, "Versand läuft noch oder wurde bereits geprüft");
    const result = await tx.mailEvent.updateMany({
      where: { id: event.id, status: event.status, reminderStage: stage },
      data: {
        status: accepted ? "ACCEPTED" : "FAILED",
        reminderStage: accepted ? stage : null,
        completedAt: new Date(),
        smtpResponse: [event.smtpResponse, `Manuell geprüft von ${userId}: ${accepted ? "angenommen" : "nicht angenommen"}`].filter(Boolean).join("\n"),
      },
    });
    if (!result.count) throw new ApiError(409, "Der Versandstatus wurde inzwischen geändert");
    if (accepted) await tx.invoice.update({
      where: { id: invoiceId }, data: { reminderCount: stage, lastReminderAt: event.createdAt },
    });
    return { accepted };
  });
}
