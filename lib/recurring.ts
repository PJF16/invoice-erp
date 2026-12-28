import { prisma } from "@/lib/prisma";
import { createDraftInvoiceTx, finalizeInvoiceTx, type LineInput } from "@/lib/invoices";
import { deliverRecurringInvoice, retryPendingRecurringDeliveries } from "@/lib/mailer";
import { getSettings } from "@/lib/settings";
import { ApiError } from "@/lib/api-helpers";
import { addInterval, addDays, businessDay, hasRecurringBacklog } from "@/lib/dates";
import { adjustedUnitPrice } from "@/lib/document-totals";

/**
 * Erzeugt aus einer Vorlage eine finalisierte Rechnung.
 * Softwareartikel-Positionen lesen Preis/Bezeichnung ERST JETZT vom Artikel —
 * Preisänderungen wirken damit automatisch auf alle künftigen Rechnungen.
 */
export async function generateInvoiceFromTemplate(templateId: string, userId: string, expectedRun?: Date) {
  // Den beim Auslösen sichtbaren Termin behalten; ein konkurrierender Lauf darf
  // nach dem Warten nicht versehentlich schon die nächste Periode abrechnen.
  const observed = expectedRun ?? (await prisma.recurringInvoice.findUnique({ where: { id: templateId }, select: { nextRun: true } }))?.nextRun;
  if (!observed) throw new ApiError(404, "Vorlage nicht gefunden");
  const { invoice, template } = await prisma.$transaction(async (tx) => {
  await tx.$queryRaw`SELECT "id" FROM "RecurringInvoice" WHERE "id" = ${templateId} FOR UPDATE`;
  const template = await tx.recurringInvoice.findUnique({
    where: { id: templateId },
    include: {
      lines: { orderBy: { position: "asc" }, include: { softwareItem: true } },
      customer: true,
    },
  });
  if (!template) throw new ApiError(404, "Vorlage nicht gefunden");
  if (expectedRun && !template.active) throw new ApiError(409, "Die Vorlage wurde deaktiviert");
  if (template.lines.length === 0) throw new Error(`Vorlage „${template.name}" hat keine Positionen`);

  if (template.nextRun.getTime() !== observed.getTime()) throw new ApiError(409, "Diese Abrechnungsperiode wurde bereits verarbeitet. Bitte die Seite aktualisieren.");
  const now = businessDay();
  // Intervall und Datum unter der Zeilensperre erneut prüfen.
  if (expectedRun && hasRecurringBacklog(template.nextRun, template.interval, now)) {
    throw new ApiError(409, "Mehrere Termine sind fällig. Bitte die nächste Ausführung prüfen.");
  }
  const settings = await getSettings(tx);

  const periodStart = template.nextRun;
  const periodEnd = addDays(addInterval(periodStart, template.interval), -1);

  const lines: LineInput[] = template.lines.map((line) => {
    if (line.softwareItem) {
      return {
        description: [
          line.softwareItem.name,
          line.softwareItem.description?.trim(),
          line.description?.trim(),
        ].filter(Boolean).join("\n"),
        quantity: Number(line.quantity),
        unit: line.unit || line.softwareItem.unit,
        unitPrice: adjustedUnitPrice(Number(line.softwareItem.unitPrice), {
          ...line, priceAdjustmentValue: Number(line.priceAdjustmentValue),
        }),
        taxRate: line.taxRate,
        supplyKind: line.softwareItem.supplyKind,
        softwareItemId: line.softwareItemId,
      };
    }
    return {
      description: line.description ?? "",
      quantity: Number(line.quantity),
      unit: line.unit,
      unitPrice: Number(line.unitPrice ?? 0),
      taxRate: line.taxRate,
      supplyKind: line.supplyKind,
    };
  });

  const dueDate = addDays(now, template.customer.paymentDays ?? settings.paymentDays);
  const draft = await createDraftInvoiceTx(tx, {
    customerId: template.customerId,
    issueDate: now,
    dueDate,
    deliveryDate: lines.some((line) => line.supplyKind === "GOODS") ? periodStart : null,
    servicePeriodStart: periodStart,
    servicePeriodEnd: periodEnd,
    taxTreatment: template.taxTreatment,
    notes: template.notes,
    lines,
    recurringInvoiceId: template.id,
    recurringPeriod: template.nextRun,
    recurringAutoSend: template.autoSend,
  });

  const invoice = await finalizeInvoiceTx(tx, draft.id, userId);

  await tx.recurringInvoice.update({
    where: { id: template.id },
    data: { nextRun: addInterval(template.nextRun, template.interval) },
  });

  return { invoice, template };
  }, { timeout: 15_000 });

  // Die Rechnung bleibt bei SMTP-Problemen als offener Versandauftrag gespeichert.
  let emailSent = false;
  let emailError: string | null = null;
  if (template.autoSend) {
    try {
      const result = await deliverRecurringInvoice(invoice.id);
      emailSent = result.recurringDeliveryState === "SENT";
    } catch (error) {
      emailError = error instanceof Error ? error.message : "Versand fehlgeschlagen";
    }
  }

  return { invoice, emailSent, emailError };
}

async function getSystemUserId(): Promise<string | null> {
  const admin = await prisma.user.findFirst({ where: { role: "ADMIN" }, orderBy: { createdAt: "asc" } });
  return admin?.id ?? null;
}

/** Der Scheduler darf je Vorlage nur eine einzelne fällige Periode abrechnen. */
export async function runDueRecurringInvoices() {
  const now = new Date();
  const today = businessDay(now);
  const due = await prisma.recurringInvoice.findMany({
    where: { active: true, nextRun: { lte: now } },
  });
  if (due.length === 0) return { generated: 0, ...(await retryPendingRecurringDeliveries()) };

  const userId = await getSystemUserId();
  if (!userId) return { generated: 0, ...(await retryPendingRecurringDeliveries()) };

  let generated = 0;
  for (const template of due) {
    if (hasRecurringBacklog(template.nextRun, template.interval, today)) continue;
    try {
      await generateInvoiceFromTemplate(template.id, userId, template.nextRun);
      generated++;
    } catch (e) {
      console.error(`Wiederkehrende Rechnung „${template.name}" fehlgeschlagen:`, e);
    }
  }
  // Auch nach einem Fehler bei der Erzeugung andere offene Versandaufträge prüfen.
  const delivery = await retryPendingRecurringDeliveries();
  return { generated, ...delivery };
}
