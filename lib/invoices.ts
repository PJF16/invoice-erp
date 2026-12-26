import { prisma } from "@/lib/prisma";
import { ApiError } from "@/lib/api-helpers";
import { bookMovementTx, compareStock, type Tx } from "@/lib/movements";
import { getSettings } from "@/lib/settings";
import { lockInvoice } from "@/lib/locks";
import { assignInvoiceNumberTx } from "@/lib/document-numbers";
import type { SupplyKind, TaxTreatment } from "@/lib/generated/prisma/enums";
import { assessTaxTreatment } from "@/lib/tax-rules";
import { normalizeVatId } from "@/lib/vat-id";
import { calculateDocumentTotals } from "@/lib/document-totals";
import { invoiceIssuer, invoiceTaxBreakdown } from "@/lib/invoice-snapshot";

export const TAX_NOTES: Record<Exclude<TaxTreatment, "STANDARD">, string> = {
  REVERSE_CHARGE: "Steuerschuldnerschaft des Leistungsempfängers (Reverse Charge).",
  INTRA_EU_SUPPLY: "Steuerfreie innergemeinschaftliche Lieferung (Art 6 Abs 1 UStG).",
  EXPORT: "Steuerfreie Ausfuhrlieferung (§ 7 UStG).",
  THIRD_COUNTRY_SERVICE: "Nicht steuerbar in Österreich/EU (Reverse Charge).",
};

export const TAX_TREATMENT_LABELS: Record<TaxTreatment, string> = {
  STANDARD: "Standard (USt)",
  REVERSE_CHARGE: "Reverse Charge (Steuerschuld beim Leistungsempfänger)",
  INTRA_EU_SUPPLY: "Innergemeinschaftliche Lieferung (steuerfrei)",
  EXPORT: "Ausfuhr Drittland (steuerfrei)",
  THIRD_COUNTRY_SERVICE: "B2B-Dienstleistung Drittland (in Österreich nicht steuerbar)",
};

export type LineInput = {
  description: string;
  quantity: number;
  unit: string;
  unitPrice: number;
  taxRate: number;
  supplyKind: SupplyKind;
  softwareItemId?: string | null;
  itemId?: string | null;
  warehouseId?: string | null;
  sourceMovementId?: string | null;
  sourceDeliveryNoteLineId?: string | null;
};

/**
 * Berechnet Netto/USt/Brutto. Bei allen Steuerbehandlungen außer STANDARD
 * wird keine österreichische USt berechnet (Reverse Charge, ig. Lieferung, Ausfuhr).
 * Der interne Steuersatz 0 dient nur der Datenkompatibilität und wird nicht als 0% ausgewiesen.
 */
export function computeTotals(lines: LineInput[], treatment: TaxTreatment) {
  return calculateDocumentTotals(lines, treatment === "STANDARD");
}

type CreateInvoiceInput = {
  customerId: string;
  issueDate: Date;
  dueDate: Date;
  deliveryDate?: Date | null;
  servicePeriodStart?: Date | null;
  servicePeriodEnd?: Date | null;
  taxTreatment: TaxTreatment;
  notes?: string | null;
  lines: LineInput[];
  recurringInvoiceId?: string | null;
  recurringPeriod?: Date;
  recurringAutoSend?: boolean;
};

async function validateSourceMovements(tx: Tx, input: CreateInvoiceInput) {
  const sourceIds = input.lines
    .map((line) => line.sourceMovementId)
    .filter((id): id is string => Boolean(id));
  if (new Set(sourceIds).size !== sourceIds.length) {
    throw new ApiError(400, "Eine Kundenübergabe kann nur einmal verrechnet werden");
  }
  if (sourceIds.length === 0) return sourceIds;

  const movements = await tx.movement.findMany({ where: { id: { in: sourceIds } }, include: { deliveryNoteLine: { select: { id: true } } } });
  const byId = new Map(movements.map((movement) => [movement.id, movement]));
  for (const line of input.lines) {
    if (!line.sourceMovementId) continue;
    const movement = byId.get(line.sourceMovementId);
    if (!movement) throw new ApiError(404, "Kundenübergabe nicht gefunden");
    if (movement.deliveryNoteLine) throw new ApiError(400, "Keine direkte Kundenübergabe. Lieferscheinpositionen bitte über den Lieferschein verrechnen.");
    if (
      movement.type !== "OUT" ||
      movement.customerId !== input.customerId ||
      movement.billingStatus !== "PENDING"
    ) {
      throw new ApiError(400, "Die Kundenübergabe ist nicht mehr zur Verrechnung verfügbar");
    }
    if (
      line.softwareItemId ||
      line.itemId !== movement.itemId ||
      line.warehouseId !== movement.warehouseId ||
      line.quantity !== Math.abs(movement.quantity)
    ) {
      throw new ApiError(400, "Artikel und Menge einer Kundenübergabe dürfen nicht verändert werden");
    }
  }
  return sourceIds;
}

async function reserveSourceMovements(tx: Tx, sourceIds: string[]) {
  if (sourceIds.length === 0) return;
  const updated = await tx.movement.updateMany({
    where: { id: { in: sourceIds }, billingStatus: "PENDING" },
    data: { billingStatus: "INVOICED" },
  });
  if (updated.count !== sourceIds.length) {
    throw new ApiError(409, "Eine Kundenübergabe wurde zwischenzeitlich geändert");
  }
}

async function validateSourceDeliveryLines(tx: Tx, input: CreateInvoiceInput) {
  const sourceIds = input.lines.map((line) => line.sourceDeliveryNoteLineId).filter((id): id is string => Boolean(id));
  if (new Set(sourceIds).size !== sourceIds.length) throw new ApiError(400, "Eine Kundenübergabe kann nur einmal verrechnet werden");
  if (sourceIds.length === 0) return [];
  const deliveryLines = await tx.deliveryNoteLine.findMany({
    where: { id: { in: sourceIds } },
    include: { deliveryNote: true, movement: { select: { billingStatus: true, invoiceLine: { select: { id: true } } } } },
  });
  const byId = new Map(deliveryLines.map((line) => [line.id, line]));
  for (const line of input.lines) {
    if (!line.sourceDeliveryNoteLineId) continue;
    const source = byId.get(line.sourceDeliveryNoteLineId);
    if (!source) throw new ApiError(404, "Kundenübergabe nicht gefunden");
    if (source.movement && (source.movement.billingStatus !== "PENDING" || source.movement.invoiceLine)) {
      throw new ApiError(409, "Die Lagerbewegung ist bereits verrechnet oder storniert");
    }
    if (source.deliveryNote.status !== "ACTIVE" || source.deliveryNote.customerId !== input.customerId || source.billingStatus !== "PENDING") {
      throw new ApiError(400, "Die Kundenübergabe ist nicht mehr zur Verrechnung verfügbar");
    }
    if (line.softwareItemId || line.itemId !== source.itemId || (line.warehouseId ?? null) !== source.warehouseId || line.quantity !== source.quantity - source.canceledQuantity) {
      throw new ApiError(400, "Artikel und Menge einer Kundenübergabe dürfen nicht verändert werden");
    }
  }
  return deliveryLines.map(({ id, canceledQuantity }) => ({ id, canceledQuantity }));
}

async function reserveSourceDeliveryLines(tx: Tx, sources: { id: string; canceledQuantity: number }[]) {
  if (sources.length === 0) return;
  const updated = await tx.deliveryNoteLine.updateMany({
    where: { OR: sources, billingStatus: "PENDING", deliveryNote: { status: "ACTIVE" } },
    data: { billingStatus: "INVOICED" },
  });
  if (updated.count !== sources.length) throw new ApiError(409, "Eine Kundenübergabe wurde zwischenzeitlich geändert");
  const sourceIds = sources.map(({ id }) => id);
  const movements = await tx.deliveryNoteLine.findMany({ where: { id: { in: sourceIds }, movementId: { not: null } }, select: { movementId: true } });
  await tx.movement.updateMany({ where: { id: { in: movements.flatMap((line) => line.movementId ? [line.movementId] : []) } }, data: { billingStatus: "INVOICED" } });
}

function invoiceLinesData(lines: ReturnType<typeof computeTotals>["lines"]) {
  return lines.map((line, i) => ({
    position: i + 1,
    description: line.description,
    quantity: line.quantity,
    unit: line.unit,
    unitPrice: line.unitPrice,
    taxRate: line.taxRate,
    lineNet: line.lineNet,
    supplyKind: line.supplyKind,
    softwareItemId: line.softwareItemId ?? null,
    itemId: line.itemId ?? null,
    warehouseId: line.warehouseId ?? null,
    sourceMovementId: line.sourceMovementId ?? null,
    sourceDeliveryNoteLineId: line.sourceDeliveryNoteLineId ?? null,
  }));
}

async function resolveReferencedSupplyKinds(tx: Tx, lines: LineInput[]): Promise<LineInput[]> {
  const softwareIds = [...new Set(lines.flatMap((line) => line.softwareItemId ? [line.softwareItemId] : []))];
  const itemIds = [...new Set(lines.flatMap((line) => line.itemId ? [line.itemId] : []))];
  const [softwareItems, items] = await Promise.all([
    tx.softwareItem.findMany({ where: { id: { in: softwareIds } }, select: { id: true, supplyKind: true } }),
    tx.item.findMany({ where: { id: { in: itemIds } }, select: { id: true, supplyKind: true } }),
  ]);
  if (softwareItems.length !== softwareIds.length) throw new ApiError(404, "Gespeicherte Leistung nicht gefunden");
  if (items.length !== itemIds.length) throw new ApiError(404, "Hardware-Artikel nicht gefunden");
  const softwareKinds = new Map(softwareItems.map((item) => [item.id, item.supplyKind]));
  const itemKinds = new Map(items.map((item) => [item.id, item.supplyKind]));
  return lines.map((line) => ({
    ...line,
    supplyKind: line.softwareItemId
      ? softwareKinds.get(line.softwareItemId)!
      : line.itemId
        ? itemKinds.get(line.itemId)!
        : line.supplyKind,
  }));
}

export async function createDraftInvoice(input: CreateInvoiceInput) {
  return prisma.$transaction((tx) => createDraftInvoiceTx(tx, input));
}

export async function createDraftInvoiceTx(tx: Tx, input: CreateInvoiceInput) {
  if (input.lines.length === 0) throw new ApiError(400, "Mindestens eine Position ist erforderlich");

  // Skonto aus den Firmeneinstellungen einfrieren — außer bei automatisch aus
  // Vorlagen erzeugten (wiederkehrenden) Rechnungen.
  const settings = input.recurringInvoiceId ? null : await getSettings(tx);
  const skontoPercent = settings?.skontoPercent ?? 0;
  const skontoDays = settings?.skontoDays ?? 0;

    const resolvedLines = await resolveReferencedSupplyKinds(tx, input.lines);
    const { lines, netTotal, taxTotal, grossTotal } = computeTotals(resolvedLines, input.taxTreatment);
    const sourceIds = await validateSourceMovements(tx, input);
    const deliverySources = await validateSourceDeliveryLines(tx, input);
    // Vor dem Anlegen der Positionen atomar reservieren. So endet ein
    // paralleler Entwurf kontrolliert mit 409 statt an der Unique-Constraint.
    await reserveSourceMovements(tx, sourceIds);
    await reserveSourceDeliveryLines(tx, deliverySources);
    const invoice = await tx.invoice.create({
      data: {
        customerId: input.customerId,
        issueDate: input.issueDate,
        dueDate: input.dueDate,
        deliveryDate: input.deliveryDate ?? null,
        servicePeriodStart: input.servicePeriodStart ?? null,
        servicePeriodEnd: input.servicePeriodEnd ?? null,
        taxTreatment: input.taxTreatment,
        notes: input.notes ?? null,
        recurringInvoiceId: input.recurringInvoiceId ?? null,
        recurringPeriod: input.recurringPeriod ?? null,
        recurringDeliveryState: input.recurringAutoSend ? "PENDING" : null,
        netTotal,
        taxTotal,
        grossTotal,
        skontoPercent,
        skontoDays,
        lines: { create: invoiceLinesData(lines) },
      },
      include: { lines: true },
    });
    return invoice;
}

export async function updateDraftInvoice(invoiceId: string, input: CreateInvoiceInput) {
  if (input.lines.length === 0) throw new ApiError(400, "Mindestens eine Position ist erforderlich");
  return prisma.$transaction(async (tx) => {
    await lockInvoice(tx, invoiceId);
    const existing = await tx.invoice.findUnique({
      where: { id: invoiceId },
      include: { lines: { select: { sourceMovementId: true, sourceDeliveryNoteLineId: true } } },
    });
    if (!existing) throw new ApiError(404, "Rechnung nicht gefunden");
    if (existing.status !== "DRAFT") throw new ApiError(400, "Nur Entwürfe können bearbeitet werden");

    const resolvedLines = await resolveReferencedSupplyKinds(tx, input.lines);
    const { lines, netTotal, taxTotal, grossTotal } = computeTotals(resolvedLines, input.taxTreatment);

    const oldSourceIds = existing.lines
      .map((line) => line.sourceMovementId)
      .filter((id): id is string => Boolean(id));
    if (oldSourceIds.length > 0) {
      await tx.movement.updateMany({ where: { id: { in: oldSourceIds } }, data: { billingStatus: "PENDING" } });
    }
    const oldDeliverySourceIds = existing.lines.map((line) => line.sourceDeliveryNoteLineId).filter((id): id is string => Boolean(id));
    if (oldDeliverySourceIds.length > 0) {
      await tx.deliveryNoteLine.updateMany({ where: { id: { in: oldDeliverySourceIds } }, data: { billingStatus: "PENDING" } });
      const linked = await tx.deliveryNoteLine.findMany({ where: { id: { in: oldDeliverySourceIds }, movementId: { not: null } }, select: { movementId: true } });
      await tx.movement.updateMany({ where: { id: { in: linked.flatMap((line) => line.movementId ? [line.movementId] : []) } }, data: { billingStatus: "PENDING" } });
    }
    await tx.invoiceLine.deleteMany({ where: { invoiceId } });
    const sourceIds = await validateSourceMovements(tx, input);
    const deliverySources = await validateSourceDeliveryLines(tx, input);
    await reserveSourceMovements(tx, sourceIds);
    await reserveSourceDeliveryLines(tx, deliverySources);
    const invoice = await tx.invoice.update({
      where: { id: invoiceId },
      data: {
        customerId: input.customerId,
        issueDate: input.issueDate,
        dueDate: input.dueDate,
        deliveryDate: input.deliveryDate ?? null,
        servicePeriodStart: input.servicePeriodStart ?? null,
        servicePeriodEnd: input.servicePeriodEnd ?? null,
        taxTreatment: input.taxTreatment,
        notes: input.notes ?? null,
        netTotal,
        taxTotal,
        grossTotal,
        lines: { create: invoiceLinesData(lines) },
      },
      include: { lines: true },
    });
    return invoice;
  });
}

export async function deleteDraftInvoice(invoiceId: string) {
  return prisma.$transaction(async (tx) => {
    await lockInvoice(tx, invoiceId);
    const existing = await tx.invoice.findUnique({
      where: { id: invoiceId },
      include: { lines: { select: { sourceMovementId: true, sourceDeliveryNoteLineId: true } } },
    });
    if (!existing) throw new ApiError(404, "Rechnung nicht gefunden");
    if (existing.status !== "DRAFT") {
      throw new ApiError(400, "Nur Entwürfe können gelöscht werden — finalisierte Rechnungen stornieren");
    }
    const sourceIds = existing.lines
      .map((line) => line.sourceMovementId)
      .filter((id): id is string => Boolean(id));
    if (sourceIds.length > 0) {
      await tx.movement.updateMany({ where: { id: { in: sourceIds } }, data: { billingStatus: "PENDING" } });
    }
    const deliverySourceIds = existing.lines.map((line) => line.sourceDeliveryNoteLineId).filter((id): id is string => Boolean(id));
    if (deliverySourceIds.length > 0) {
      await tx.deliveryNoteLine.updateMany({ where: { id: { in: deliverySourceIds } }, data: { billingStatus: "PENDING" } });
      const linked = await tx.deliveryNoteLine.findMany({ where: { id: { in: deliverySourceIds }, movementId: { not: null } }, select: { movementId: true } });
      await tx.movement.updateMany({ where: { id: { in: linked.flatMap((line) => line.movementId ? [line.movementId] : []) } }, data: { billingStatus: "PENDING" } });
    }
    if (existing.sourceOfferId) {
      await tx.offer.update({
        where: { id: existing.sourceOfferId },
        data: { status: "ACCEPTED", convertedAt: null },
      });
    }
    await tx.invoice.delete({ where: { id: invoiceId } });
  });
}

/**
 * Finalisiert einen Entwurf: vergibt die konfigurierte fortlaufende
 * Rechnungsnummer, friert die Kundendaten ein und bucht
 * Hardware-Positionen aus dem Lager aus. Alles in einer Transaktion.
 */
export async function finalizeInvoice(
  invoiceId: string,
  userId: string,
  options: { acknowledgeUidWarning?: boolean; uidCheckOverrideReason?: string | null } = {},
) {
  return prisma.$transaction((tx) => finalizeInvoiceTx(tx, invoiceId, userId, options));
}

export async function finalizeInvoiceTx(
  tx: Tx,
  invoiceId: string,
  userId: string,
  options: { acknowledgeUidWarning?: boolean; uidCheckOverrideReason?: string | null } = {},
) {
    await lockInvoice(tx, invoiceId);
    const invoice = await tx.invoice.findUnique({
      where: { id: invoiceId },
      include: { lines: true, customer: true },
    });
    if (!invoice) throw new ApiError(404, "Rechnung nicht gefunden");
    if (invoice.status !== "DRAFT") throw new ApiError(400, "Nur Entwürfe können finalisiert werden");

    if (invoice.dueDate < invoice.issueDate) throw new ApiError(400, "Fälligkeit darf nicht vor dem Rechnungsdatum liegen");
    if (invoice.servicePeriodStart && invoice.servicePeriodEnd && invoice.servicePeriodEnd < invoice.servicePeriodStart) {
      throw new ApiError(400, "Das Ende des Leistungszeitraums darf nicht vor dem Beginn liegen");
    }
    if (invoice.lines.some((line) => Number(line.quantity) <= 0)) throw new ApiError(400, "Menge muss mindestens 0,01 betragen");
    if (await tx.movement.count({ where: { deliveryNoteLine: { isNot: null }, invoiceLine: { invoiceId } } })) {
      throw new ApiError(409, "Bitte die Lagerbewegung im Entwurf durch die zugehörige Lieferscheinposition ersetzen");
    }
    const supplyKinds = invoice.lines.map((line) => line.supplyKind);
    const hasGoods = supplyKinds.includes("GOODS");
    const hasServices = supplyKinds.some((kind) => kind === "SERVICE" || kind === "ELECTRONIC_SERVICE");
    if (hasGoods && !invoice.deliveryDate) {
      throw new ApiError(409, "Für Warenpositionen ist ein Lieferdatum erforderlich", "PERFORMANCE_DATE_REQUIRED");
    }
    if (hasServices && (!invoice.servicePeriodStart || !invoice.servicePeriodEnd)) {
      throw new ApiError(409, "Für Dienstleistungen ist ein Leistungszeitraum erforderlich", "PERFORMANCE_DATE_REQUIRED");
    }

    const assessment = assessTaxTreatment({
      customerType: invoice.customer.customerType,
      countryCode: invoice.customer.countryCode,
      uid: invoice.customer.uid,
      supplyKinds,
    });
    if (assessment.reason.startsWith("Waren und Dienstleistungen")) {
      throw new ApiError(409, assessment.reason, "MIXED_TAX_TREATMENTS", { warnings: assessment.warnings });
    }
    if (assessment.expectedTreatment && invoice.taxTreatment !== assessment.expectedTreatment) {
      throw new ApiError(
        409,
        `Die Steuerbehandlung passt nicht zur Konstellation. Erwartet: ${TAX_TREATMENT_LABELS[assessment.expectedTreatment]}.`,
        "TAX_TREATMENT_MISMATCH",
        { expectedTreatment: assessment.expectedTreatment, reason: assessment.reason },
      );
    }

    let vatVerification = null;
    if (assessment.requiresValidUid) {
      vatVerification = await latestVatVerification(tx, invoice.customerId, invoice.customer.uid, invoice.customer.countryCode);
      if (vatVerification?.status !== "VALID" && !options.acknowledgeUidWarning) {
        const state = vatVerification?.status === "INVALID"
          ? "Die letzte VIES-Prüfung war ungültig."
          : vatVerification?.status === "UNAVAILABLE"
            ? "VIES war bei der letzten Prüfung nicht erreichbar."
            : "Es liegt keine erfolgreiche VIES-Prüfung vor.";
        throw new ApiError(
          409,
          `${state} UID erneut prüfen oder die Rechnung nach manueller Prüfung trotzdem finalisieren.`,
          "UID_CHECK_WARNING",
          { verificationStatus: vatVerification?.status ?? null },
        );
      }
    }

    const number = await assignInvoiceNumberTx(tx, invoice.issueDate);
    const issuerSnapshot = invoiceIssuer(await getSettings(tx));
    const { lines, netTotal, taxTotal, grossTotal, taxBreakdown } = calculateDocumentTotals(
      invoice.lines.map((line) => ({
        ...line, storedLineNet: line.lineNet, quantity: Number(line.quantity), unitPrice: Number(line.unitPrice),
      })),
      invoice.taxTreatment === "STANDARD",
    );

    for (const line of [...lines].sort(compareStock)) {
      if (!line.storedLineNet.equals(line.lineNet)) {
        await tx.invoiceLine.update({ where: { id: line.id }, data: { lineNet: line.lineNet } });
      }
      if (line.itemId && line.warehouseId && !line.sourceMovementId && !line.sourceDeliveryNoteLineId) {
        const { movement } = await bookMovementTx(tx, {
          itemId: line.itemId,
          warehouseId: line.warehouseId,
          type: "OUT",
          quantity: Math.round(Number(line.quantity)),
          userId,
          customerId: invoice.customerId,
          billingStatus: "INVOICED",
          note: `Rechnung ${number}`,
        });
        await tx.invoiceLine.update({
          where: { id: line.id },
          data: { sourceMovementId: movement.id, stockBookedByInvoice: true },
        });
      }
    }

    const c = invoice.customer;
    return tx.invoice.update({
      where: { id: invoiceId },
      data: {
        number,
        status: grossTotal === 0 ? "PAID" : "OPEN",
        paidAt: grossTotal === 0 ? invoice.issueDate : null,
        issuerSnapshot,
        netTotal,
        taxTotal,
        grossTotal,
        taxBreakdown,
        customerName: c.name,
        customerAddress: [c.street, `${c.zip} ${c.city}`.trim(), c.country]
          .filter(Boolean)
          .join("\n"),
        customerUid: c.uid,
        customerCountryCode: c.countryCode,
        customerType: c.customerType,
        taxDecisionReason: [assessment.reason, ...assessment.warnings].join(" "),
        vatVerificationId: vatVerification?.id ?? null,
        uidCheckOverrideReason: assessment.requiresValidUid && vatVerification?.status !== "VALID"
          ? options.uidCheckOverrideReason?.trim() || "Trotz UID-Warnung nach manueller Prüfung finalisiert."
          : null,
      },
      include: { lines: true, customer: true },
    });
}

/**
 * Storniert eine Rechnung buchhalterisch korrekt: erzeugt eine Stornorechnung
 * (eigener Beleg mit eigener Nummer und negierten Beträgen), bucht ausgebuchte
 * Hardware zurück ins Lager und setzt die Originalrechnung auf CANCELED.
 */
export async function createStornoInvoice(invoiceId: string, userId: string) {
  return prisma.$transaction(async (tx) => {
    await lockInvoice(tx, invoiceId);
    const invoice = await tx.invoice.findUnique({
      where: { id: invoiceId },
      include: { lines: true, stornoInvoices: true },
    });
    if (!invoice) throw new ApiError(404, "Rechnung nicht gefunden");
    if (invoice.type !== "INVOICE") throw new ApiError(400, "Stornorechnungen können nicht storniert werden");
    if (invoice.status === "DRAFT") throw new ApiError(400, "Entwürfe können gelöscht statt storniert werden");
    if (invoice.status === "CANCELED" || invoice.stornoInvoices.length > 0) {
      throw new ApiError(400, "Rechnung ist bereits storniert");
    }

    const now = new Date();
    const number = await assignInvoiceNumberTx(tx, now);
    const breakdown = invoiceTaxBreakdown(invoice);

    for (const line of [...invoice.lines].sort(compareStock)) {
      if (line.sourceDeliveryNoteLineId) {
        const source = await tx.deliveryNoteLine.update({
          where: { id: line.sourceDeliveryNoteLineId },
          data: { billingStatus: "PENDING" },
          select: { movementId: true },
        });
        if (source.movementId) await tx.movement.update({ where: { id: source.movementId }, data: { billingStatus: "PENDING" } });
      } else if (line.sourceMovementId && !line.stockBookedByInvoice) {
        await tx.movement.update({ where: { id: line.sourceMovementId }, data: { billingStatus: "PENDING" } });
        await tx.deliveryNoteLine.updateMany({ where: { movementId: line.sourceMovementId }, data: { billingStatus: "PENDING" } });
      } else if (line.itemId && line.warehouseId && line.stockBookedByInvoice) {
        await bookMovementTx(tx, {
          itemId: line.itemId,
          warehouseId: line.warehouseId,
          type: "IN",
          quantity: Math.round(Number(line.quantity)),
          userId,
          note: `Stornorechnung ${number} zu ${invoice.number}`,
        });
        if (line.sourceMovementId) {
          await tx.movement.update({
            where: { id: line.sourceMovementId },
            data: { billingStatus: "CANCELED", canceledAt: now, canceledById: userId, canceledReason: `Stornorechnung ${number}` },
          });
        }
      }
    }

    // Aktive eindeutige Zuordnung freigeben, Herkunft am Original als Historie bewahren.
    for (const line of invoice.lines) {
      if (line.sourceDeliveryNoteLineId || (line.sourceMovementId && !line.stockBookedByInvoice)) {
        await tx.invoiceLine.update({ where: { id: line.id }, data: {
          historicalSourceMovementId: line.sourceMovementId,
          historicalSourceDeliveryNoteLineId: line.sourceDeliveryNoteLineId,
          sourceMovementId: null,
          sourceDeliveryNoteLineId: null,
        } });
      }
    }
    const storno = await tx.invoice.create({
      data: {
        number,
        type: "CREDIT_NOTE",
        relatedInvoiceId: invoice.id,
        status: "OPEN",
        customerId: invoice.customerId,
        customerName: invoice.customerName,
        customerAddress: invoice.customerAddress,
        customerUid: invoice.customerUid,
        customerCountryCode: invoice.customerCountryCode,
        customerType: invoice.customerType,
        issuerSnapshot: invoiceIssuer(await getSettings(tx)),
        issueDate: now,
        dueDate: now,
        deliveryDate: invoice.deliveryDate,
        servicePeriodStart: invoice.servicePeriodStart,
        servicePeriodEnd: invoice.servicePeriodEnd,
        taxTreatment: invoice.taxTreatment,
        taxDecisionReason: invoice.taxDecisionReason,
        vatVerificationId: invoice.vatVerificationId,
        uidCheckOverrideReason: invoice.uidCheckOverrideReason,
        notes: `Storno zu Rechnung ${invoice.number} vom ${new Intl.DateTimeFormat("de-AT", { dateStyle: "medium" }).format(invoice.issueDate)}.`,
        netTotal: -Number(invoice.netTotal),
        taxTotal: -Number(invoice.taxTotal),
        taxBreakdown: breakdown?.map(({ rate, net, tax }) => ({ rate, net: -net, tax: -tax })),
        grossTotal: -Number(invoice.grossTotal),
        lines: {
          create: invoice.lines.map((line) => ({
            position: line.position,
            description: line.description,
            quantity: Number(line.quantity),
            unit: line.unit,
            unitPrice: -Number(line.unitPrice),
            taxRate: line.taxRate,
            lineNet: -Number(line.lineNet),
            supplyKind: line.supplyKind,
            softwareItemId: line.softwareItemId,
            itemId: line.itemId,
            warehouseId: line.warehouseId,
          })),
        },
      },
    });

    await tx.invoice.update({ where: { id: invoiceId }, data: { status: "CANCELED" } });
    return storno;
  });
}

async function latestVatVerification(tx: Tx, customerId: string, uid: string | null, countryCode: string) {
  if (!uid) return null;
  return tx.vatVerification.findFirst({
    where: { customerId, ...normalizeVatId(uid, countryCode) },
    orderBy: { checkedAt: "desc" },
  });
}

export async function correctInvoiceRecipient(
  invoiceId: string,
  input: { revision: number; customerName: string; customerAddress: string; customerUid: string | null },
  userId: string,
) {
  return prisma.$transaction(async (tx) => {
    await lockInvoice(tx, invoiceId);
    const invoice = await tx.invoice.findUnique({ where: { id: invoiceId } });
    if (!invoice) throw new ApiError(404, "Rechnung nicht gefunden");
    if (!invoice.number || invoice.type !== "INVOICE" || !["OPEN", "SENT", "PAID"].includes(invoice.status)) {
      throw new ApiError(409, "Dieser Beleg kann nicht berichtigt werden.");
    }
    if (invoice.recipientRevision !== input.revision) {
      throw new ApiError(409, "Die Empfängerdaten wurden inzwischen geändert. Bitte Seite neu laden.");
    }
    const { customerName, customerAddress, customerUid, vatVerificationId, uidCheckOverrideReason } = invoice;
    if (customerAddress && !input.customerAddress) throw new ApiError(400, "Die Anschrift darf nicht entfernt werden.");
    const uidChanged = customerUid !== input.customerUid;
    if (!uidChanged && customerName === input.customerName && customerAddress === input.customerAddress) {
      throw new ApiError(400, "Keine Änderungen vorhanden.");
    }
    const requiresUid = invoice.taxTreatment === "REVERSE_CHARGE" || invoice.taxTreatment === "INTRA_EU_SUPPLY";
    const verification = uidChanged && requiresUid
      ? await latestVatVerification(tx, invoice.customerId, input.customerUid, invoice.customerCountryCode)
      : null;
    if (uidChanged && requiresUid && verification?.status !== "VALID") {
      throw new ApiError(409, "Bitte die neue UID zuerst beim Kunden erfolgreich über VIES prüfen.");
    }

    const changedAt = new Date();
    await tx.invoiceRecipientHistory.create({
      data: {
        invoiceId, revision: input.revision, customerName, customerAddress, customerUid,
        vatVerificationId, uidCheckOverrideReason, changedAt, changedById: userId,
      },
    });
    return tx.invoice.update({
      where: { id: invoiceId },
      data: {
        customerName: input.customerName,
        customerAddress: input.customerAddress,
        customerUid: input.customerUid,
        recipientRevision: { increment: 1 },
        recipientCorrectedAt: changedAt,
        ...(uidChanged && { vatVerificationId: verification?.id ?? null, uidCheckOverrideReason: null }),
      },
      select: { recipientRevision: true },
    });
  });
}
