import { prisma } from "@/lib/prisma";
import type { Prisma } from "@/lib/generated/prisma/client";
import type { bankFilterSchema } from "@/lib/validation";
import type { z } from "zod";

export type BankFilters = z.infer<typeof bankFilterSchema>;
export const pageSize = 50;
const statuses: Record<BankFilters["status"], Prisma.BankTransactionWhereInput> = {
  "": {},
  BOOKED: { payment: { isNot: null } },
  UNBOOKED: { payment: null },
  OPEN: { payment: null, ignoredAt: null, amount: { gt: 0 } },
  EXCLUDED: { payment: null, exclusionReason: { not: null } },
  IGNORED: { payment: null, ignoredAt: { not: null }, exclusionReason: null },
};

export async function bankAccounts() {
  const rows = await prisma.bankTransaction.groupBy({
    by: ["accountKey"], orderBy: { accountKey: "asc" },
    _max: { accountName: true, accountIban: true },
  });
  return rows.map(({ accountKey, _max: { accountName, accountIban } }) => ({
    key: accountKey, label: [accountName, accountIban || (accountKey === "unknown" ? "Konto unbekannt" : accountKey.slice(3))].filter(Boolean).join(" · "),
  }));
}

export async function bankOverview(filters: BankFilters) {
  const { account, status, from, to, page, direction, q } = filters;
  const search = { contains: q.replace(/[\\%_]/g, "\\$&"), mode: "insensitive" as const };
  const where: Prisma.BankTransactionWhereInput = {
    accountKey: account || undefined,
    bookingDate: { gte: from ? new Date(from) : undefined, lt: to ? new Date(Date.parse(to) + 86400000) : undefined },
    AND: [statuses[status], direction ? { amount: direction === "IN" ? { gt: 0 } : { lt: 0 } } : {}],
    OR: q ? [
      { description: search }, { counterpartyName: search }, { counterpartyIban: search },
      { paymentReference: search }, { exclusionReason: search }, { payment: { invoice: { number: search } } },
    ] : undefined,
  };
  const [total, incoming, outgoing, rows] = await prisma.$transaction([
    prisma.bankTransaction.count({ where }),
    prisma.bankTransaction.aggregate({ where: { ...where, currency: "EUR", amount: { gt: 0 } }, _sum: { amount: true } }),
    prisma.bankTransaction.aggregate({ where: { ...where, currency: "EUR", amount: { lt: 0 } }, _sum: { amount: true } }),
    prisma.bankTransaction.findMany({
      where, take: pageSize, skip: (page - 1) * pageSize, orderBy: [{ bookingDate: "desc" }, { id: "desc" }],
      select: {
        id: true, accountKey: true, source: true, csvFingerprint: true, bookingDate: true, valueDate: true, description: true,
        amount: true, currency: true, counterpartyName: true, counterpartyIban: true, paymentReference: true,
        reviewReason: true, exclusionReason: true, ignoredAt: true, payment: { select: { invoice: { select: { id: true, number: true } } } },
      },
    }),
  ], { isolationLevel: "RepeatableRead" });
  return {
    total, incoming: Number(incoming._sum.amount), outgoing: Number(outgoing._sum.amount),
    page, pageSize,
    transactions: rows.map((row) => ({
      ...row, amount: Number(row.amount),
      status: row.payment ? "BOOKED" : row.exclusionReason ? "EXCLUDED" : row.ignoredAt ? "IGNORED" : Number(row.amount) < 0 ? "OUT" : "OPEN",
    })),
  };
}
