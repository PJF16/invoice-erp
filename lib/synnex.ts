import type { Prisma, RecurringInterval, SynnexSubscription } from "@/lib/generated/prisma/client";
import { adjustedUnitPrice } from "@/lib/document-totals";
import { businessDay } from "@/lib/dates";
import { account } from "@/lib/synnex-import";

export function intervalFor(cycle: string): RecurringInterval | null {
  switch (cycle) {
    case "monthly":
    case "p1m":
      return "MONTHLY";
    case "annual":
    case "annually":
    case "yearly":
    case "p1y":
      return "YEARLY";
    case "quarterly":
    case "p3m":
      return "QUARTERLY";
    default:
      return null;
  }
}
export function eligibility(row: SynnexSubscription, today: Date) {
  if (!row.present) return "Nicht mehr im Import";
  if (row.status !== "ACTIVE") return row.status;
  if (row.ends && row.ends < today) return "Abgelaufen";
  if (!row.quantity) return "Keine Lizenzmenge";
  if (!intervalFor(row.cycle)) return "Intervall prüfen";
  if (!row.customerId || !row.softwareItemId) return "Zuordnung fehlt";
  return null;
}
// Bereits verrechnete Lizenzen können aus der aktiven Vorlage stammen.
// Offene Entwürfe zusätzlich reservieren, auch wenn erst ein Teil eingeplant ist.
export function draftGap(quantity: number, planned: number, invoiced: number, pending: number) {
  return Math.max(0, quantity - Math.max(planned, invoiced) - pending);
}

const key = (customer: string, item: string) => JSON.stringify([customer, item]);

export async function reconciliation(db: Prisma.TransactionClient, today = businessDay()) {
  const subscriptions = await db.synnexSubscription.findMany({
    where: { account },
    orderBy: [{ customerName: "asc" }, { externalId: "asc" }],
  });
  const groups = new Map<string, SynnexSubscription[]>();
  for (const row of subscriptions) {
    if (eligibility(row, today)) continue;
    const k = key(row.customerId!, row.softwareItemId!);
    const group = groups.get(k) ?? [];
    group.push(row);
    groups.set(k, group);
  }
  const ids = [...new Set([...groups.values()].map((g) => g[0].softwareItemId!))];
  const [lines, invoices, products] = await Promise.all([
    db.recurringInvoiceLine.findMany({
      where: { softwareItemId: { in: ids } },
      include: {
        recurringInvoice: {
          select: { id: true, customerId: true, interval: true, active: true, name: true },
        },
      },
    }),
    db.invoiceLine.findMany({
      where: {
        softwareItemId: { in: ids },
        invoice: {
          type: "INVOICE",
          status: { in: ["OPEN", "SENT", "PAID", "DRAFT"] },
          OR: [
            { servicePeriodStart: { lte: today }, servicePeriodEnd: { gte: today } },
            {
              servicePeriodStart: null,
              issueDate: {
                gte: new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1)),
                lte: today,
              },
            },
          ],
        },
      },
      select: {
        softwareItemId: true,
        quantity: true,
        invoice: { select: { recurringInvoiceId: true, customerId: true, status: true, id: true, number: true } },
      },
    }),
    db.softwareItem.findMany({ where: { id: { in: ids } } }),
  ]);
  return {
    subscriptions,
    groups: [...groups.values()].map((rows) => {
      const first = rows[0],
        customerId = first.customerId!,
        softwareItemId = first.softwareItemId!;
      const product = products.find((p) => p.id === softwareItemId)!;
      const interval = intervalFor(first.cycle)!;
      const months = interval === "YEARLY" ? 12 : interval === "QUARTERLY" ? 3 : 1;
      const templates = lines.filter(
        (l) => l.softwareItemId === softwareItemId && l.recurringInvoice.customerId === customerId,
      );
      const active = templates.filter((l) => l.recurringInvoice.active);
      const billed = invoices.filter(
        (l) => l.softwareItemId === softwareItemId && l.invoice.customerId === customerId,
      );
      const quantity = rows.reduce((s, r) => s + r.quantity, 0);
      const planned = active.reduce((s, l) => s + Number(l.quantity), 0);
      const invoiced = billed.reduce(
        (s, l) => s + (l.invoice.status === "DRAFT" ? 0 : Number(l.quantity)),
        0,
      );
      const pending = billed.reduce((s, l) => s + (l.invoice.status === "DRAFT" ? Number(l.quantity) : 0), 0);
      const warning = !product.active
        ? "Artikel inaktiv"
        : rows.some((r) => intervalFor(r.cycle) !== interval) ||
            active.some((l) => l.recurringInvoice.interval !== interval)
          ? "Unterschiedliche Intervalle"
          : null;
      const revenue =
        active.reduce(
          (s, l) =>
            s +
            Math.round(
              100 *
                adjustedUnitPrice(Number(product.unitPrice), {
                  ...l,
                  priceAdjustmentValue: Number(l.priceAdjustmentValue),
                }) *
                Number(l.quantity),
            ),
          0,
        ) /
        100 /
        months;
      const cost = rows.some((r) => r.purchasePrice == null)
        ? null
        : rows.reduce((s, r) => s + Math.round(100 * Number(r.purchasePrice)) * r.quantity, 0) / 100 / months;
      // Manuelle Rechnungen (auch finalisierte Zusatzentwürfe) decken eigene Lizenzen ab.
      const separate = billed.reduce((sum, line) => {
        if (line.invoice.status === "DRAFT" ||
            active.some(t => t.recurringInvoice.id === line.invoice.recurringInvoiceId)) return sum;
        return sum + Number(line.quantity);
      }, 0);
      const gap = draftGap(quantity, planned, invoiced - separate, pending + separate);
      const action = { id: first.id, customerId, softwareItemId, interval };
      return {
        action,
        rows,
        product,
        templates,
        billed,
        quantity,
        planned,
        invoiced,
        pending,
        warning,
        revenue,
        cost,
        templateQuantity:
          !warning && !templates.some((t) => !t.recurringInvoice.active) ? quantity - planned : 0,
        draftQuantity: !warning ? gap : 0,
      };
    }),
  };
}
