import { Prisma } from "@/lib/generated/prisma/browser";
import { addDays, businessDay } from "@/lib/dates";

const { Decimal } = Prisma;
type Money = InstanceType<typeof Decimal> | number;

export function skontoAmount(invoice: { grossTotal: Money; skontoPercent: number }) {
  return new Decimal(invoice.grossTotal).times(invoice.skontoPercent).div(100)
    .toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber();
}

export function skontoDeadline(invoice: { issueDate: Date; skontoPercent: number; skontoDays: number }) {
  if (invoice.skontoPercent <= 0 || invoice.skontoDays <= 0) return null;
  return addDays(businessDay(invoice.issueDate), invoice.skontoDays);
}

export function openAmount(invoice: { grossTotal: Money; paidTotal: Money; skontoGranted: Money }) {
  return new Decimal(invoice.grossTotal).minus(invoice.paidTotal).minus(invoice.skontoGranted)
    .toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber();
}
