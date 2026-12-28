import type { InvoiceStatus, InvoiceType } from "@/lib/generated/prisma/enums";
import type { Prisma } from "@/lib/generated/prisma/client";
import { businessDay } from "@/lib/dates";

const viennaHour = new Intl.DateTimeFormat("de-AT", {
  timeZone: "Europe/Vienna", hour: "2-digit", hourCycle: "h23",
});

export function startOfToday(now = new Date()) {
  // Um 00:00 UTC gilt in Wien noch der Offset der lokalen Mitternacht.
  const day = businessDay(now);
  return new Date(day.getTime() - Number(viennaHour.formatToParts(day).find((part) => part.type === "hour")!.value) * 3_600_000);
}

const invoiceLabels = {
  DRAFT: { label: "Entwurf", className: "border-gray-200 bg-gray-50 text-gray-600" },
  CREDIT_NOTE: { label: "Stornorechnung", className: "border-purple-200 bg-purple-50 text-purple-700" },
  UNPAID: { label: "Unbezahlt", className: "border-amber-200 bg-amber-50 text-amber-700" },
  PAID: { label: "Bezahlt", className: "border-green-200 bg-green-50 text-green-700" },
  CANCELED: { label: "Storniert", className: "border-red-200 bg-red-50 text-red-700" },
};

type DocumentStatus = { type: InvoiceType; status: InvoiceStatus; stornoInvoices: { id: string }[] };

export function invoiceState(invoice: DocumentStatus) {
  if (invoice.type === "CREDIT_NOTE") return "CREDIT_NOTE";
  if (invoice.stornoInvoices.length) return "CANCELED";
  if (invoice.status === "OPEN" || invoice.status === "SENT") return "UNPAID";
  return invoice.status;
}

export function invoiceBadge(invoice: DocumentStatus) {
  return invoiceLabels[invoiceState(invoice)];
}

export function unpaidWhere() {
  return {
    type: "INVOICE" as const,
    status: { in: ["OPEN", "SENT"] as InvoiceStatus[] },
    stornoInvoices: { none: {} },
  };
}

export function overdueWhere(today = startOfToday()) {
  return { ...unpaidWhere(), grossTotal: { gt: 0 }, dueDate: { lt: today } };
}

export const invoiceFilters = {
  DRAFT: invoiceLabels.DRAFT.label,
  UNPAID: invoiceLabels.UNPAID.label,
  OVERDUE: "Überfällig",
  PAID: invoiceLabels.PAID.label,
  CANCELED: invoiceLabels.CANCELED.label,
  CREDIT_NOTE: invoiceLabels.CREDIT_NOTE.label,
};

export function invoiceFilter(status?: string) {
  if (status === "OPEN" || status === "SENT") return "UNPAID";
  return status && Object.hasOwn(invoiceFilters, status) ? status as keyof typeof invoiceFilters : undefined;
}

export function invoiceStatusWhere(filter: keyof typeof invoiceFilters | undefined, today: Date): Prisma.InvoiceWhereInput {
  switch (filter) {
    case "UNPAID": return unpaidWhere();
    case "OVERDUE": return overdueWhere(today);
    case "CREDIT_NOTE": return { type: "CREDIT_NOTE" };
    case "CANCELED":
      return { type: "INVOICE", OR: [{ status: "CANCELED" }, { stornoInvoices: { some: {} } }] };
    case "DRAFT":
    case "PAID":
      return { type: "INVOICE", status: filter, stornoInvoices: { none: {} } };
    default: return {};
  }
}
