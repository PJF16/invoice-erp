import type { RecurringInterval } from "@/lib/generated/prisma/enums";

/** Kalenderintervalle in UTC; Monatsende bleibt Monatsende, ohne Monatsüberlauf. */
export function addInterval(date: Date, interval: RecurringInterval): Date {
  const d = new Date(date);
  const day = d.getUTCDate();
  const sourceLastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  const months = interval === "MONTHLY" ? 1 : interval === "QUARTERLY" ? 3 : 12;
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(day === sourceLastDay ? lastDay : Math.min(day, lastDay));
  return d;
}

// Geschäftstage als UTC-Mitternacht darstellen. So bleibt ein Kalendertag
// auch an den beiden Tagen der Zeitumstellung genau einen Zählschritt lang.
const viennaDay = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Vienna" });

export function businessDay(date = new Date()) {
  return new Date(viennaDay.format(date));
}

export function addDays(day: Date, count: number) {
  const result = new Date(day);
  result.setUTCDate(result.getUTCDate() + count);
  return result;
}

/** Sobald auch der Folgetermin fällig ist, muss der Zeitplan geprüft werden. */
export function hasRecurringBacklog(nextRun: Date, interval: RecurringInterval, today = businessDay()) {
  return addInterval(nextRun, interval) < addDays(today, 1);
}
