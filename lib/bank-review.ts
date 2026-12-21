import { prisma } from "@/lib/prisma";
import { cleanIban } from "@/lib/bank-exclusions";
import { ApiError } from "@/lib/api-helpers";
import type { Prisma } from "@/lib/generated/prisma/client";

// Eine Rücklastschrift kann Gebühren enthalten. Bei einer Referenz deshalb keinen
// identischen Betrag voraussetzen. Niemals allein aufgrund eines Texttreffers stornieren.
export async function detectReturns(references: (text: string, number: string) => boolean) {
  const debits = await prisma.bankTransaction.findMany({
    where: { amount: { lt: 0 }, currency: "EUR", reviewedAt: null, reviewReason: null, ignoredAt: null },
    select: { id: true, description: true, amount: true, accountKey: true, counterpartyIban: true, bookingDate: true, revision: true },
  });
  if (!debits.length) return;
  const invoices = await prisma.invoice.findMany({
    where: { type: "INVOICE", number: { not: null }, status: { in: ["OPEN", "SENT", "PAID"] } },
    select: { id: true, number: true, payments: { select: {
      amount: true, date: true, bankTransaction: { select: { accountKey: true, counterpartyIban: true } },
    } } },
  });
  const indexed = invoices.map((invoice) => ({
    ...invoice, key: invoice.number!.toUpperCase().replace(/[^A-Z0-9]/g, ""),
  }));
  // Noch nicht gebuchte Eingänge im selben Kontoauszug ebenfalls berücksichtigen.
  const credits = await prisma.bankTransaction.findMany({
    where: { amount: { gt: 0 }, payment: null, ignoredAt: null, currency: "EUR" },
    select: { id: true, accountKey: true, amount: true, bookingDate: true, counterpartyIban: true, description: true },
  });
  const byAmount = new Map<number, typeof credits>();
  for (const credit of credits) {
    const key = Number(credit.amount);
    if (!byAmount.has(key)) byAmount.set(key, []);
    byAmount.get(key)!.push(credit);
  }
  for (const debit of debits) {
    const iban = cleanIban(debit.counterpartyIban);
    const marked = /rück(?:lastschrift|buchung|überweisung|gabe)|rueck(?:lastschrift|buchung|ueberweisung|gabe)|chargeback|reversal|retour|return|storno/i.test(debit.description);
    const pending = (byAmount.get(-Number(debit.amount)) ?? []).filter((credit) =>
      credit.accountKey === debit.accountKey && credit.bookingDate <= debit.bookingDate &&
      (marked || (iban && cleanIban(credit.counterpartyIban) === iban)));
    const texts = [debit.description, ...pending.map((row) => row.description)];
    const compact = texts.map((text) => text.toUpperCase().replace(/[^A-Z0-9]/g, ""));
    const matches = indexed.filter((invoice) =>
      texts.some((text, i) => compact[i].includes(invoice.key) && references(text, invoice.number!)) ||
      invoice.payments.some((p) => p.date <= debit.bookingDate && Number(p.amount) === -Number(debit.amount) &&
        (!p.bankTransaction || p.bankTransaction.accountKey === debit.accountKey) &&
        (marked || (iban && cleanIban(p.bankTransaction?.counterpartyIban) === iban))));
    if (!matches.length && !marked && !pending.length) continue;
    if (pending.length) await prisma.bankTransaction.updateMany({
      where: { id: { in: pending.map((row) => row.id) }, payment: null }, data: { manualOnly: true },
    });
    await prisma.bankTransaction.updateMany({
      where: { id: debit.id, revision: debit.revision, reviewedAt: null, reviewReason: null },
      data: { reviewReason: "Mögliche Rückbuchung", reviewInvoiceIds: matches.map((i) => i.id), manualOnly: true },
    });
  }
}

export async function bankReviews() {
  const rows = await prisma.bankTransaction.findMany({
    where: { reviewReason: { not: null } }, orderBy: { bookingDate: "desc" },
    select: { id: true, revision: true, bookingDate: true, description: true, amount: true, currency: true,
      reviewReason: true, reviewInvoiceIds: true, accountIban: true },
  });
  const invoices = await prisma.invoice.findMany({
    where: { id: { in: rows.flatMap((r) => r.reviewInvoiceIds) } },
    select: { id: true, number: true, customerName: true },
  });
  return rows.map(({ reviewInvoiceIds, ...row }) => ({
    ...row, amount: Number(row.amount), bookingDate: row.bookingDate.toISOString(),
    invoices: invoices.filter((invoice) => reviewInvoiceIds.includes(invoice.id)),
  }));
}

export async function confirmBankReview(id: string, revision: number, userId: string) {
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "BankTransaction" WHERE id = ${id} FOR UPDATE`;
    const row = await tx.bankTransaction.findUnique({ where: { id }, include: { payment: true } });
    if (!row?.reviewReason || row.revision !== revision) throw new ApiError(409, "Bitte die Bankdaten neu laden.");
    if (row.payment && (!row.payment.amount.equals(row.amount) || row.payment.date.getTime() !== row.bookingDate.getTime())) {
      throw new ApiError(409, "Bitte zuerst die abweichende Zahlung bei der Rechnung entfernen und anschließend neu zuordnen.");
    }
    await tx.bankTransaction.update({ where: { id }, data: { reviewReason: null, reviewedById: userId, reviewedAt: new Date() } });
  });
}

export async function checkCorrections(tx: Prisma.TransactionClient, rows: Prisma.BankTransactionCreateManyInput[]) {
  const byKey = new Map(rows.map((row) => [row.fingerprint, row]));
  const saved = await tx.bankTransaction.findMany({
    where: { fingerprint: { in: [...byKey.keys()] } }, include: { payment: true },
  });
  let corrected = 0;
  for (const old of saved) {
    const row = byKey.get(old.fingerprint)!;
    if (old.amount.equals(String(row.amount)) && old.description === row.description &&
        old.bookingDate.getTime() === new Date(row.bookingDate).getTime() &&
        old.valueDate.getTime() === new Date(row.valueDate).getTime() &&
        old.counterpartyIban === (row.counterpartyIban ?? null) && old.counterpartyName === (row.counterpartyName ?? null) &&
        old.paymentReference === (row.paymentReference ?? null) && old.currency === row.currency && old.accountKey === row.accountKey) continue;
    const { amount, bookingDate, valueDate, currency, accountIban, accountKey, accountName, description,
      paymentReference, counterpartyName, counterpartyIban } = row;
    await tx.bankTransaction.update({
      where: { id: old.id, revision: old.revision },
      data: { amount, bookingDate, valueDate, currency, accountIban, accountKey, accountName, description,
        paymentReference, counterpartyName: counterpartyName ?? null, counterpartyIban: counterpartyIban ?? null,
        revision: { increment: 1 }, manualOnly: true, reviewedAt: null, reviewedById: null,
        ignoredAt: null, exclusionReason: null,
        reviewReason: "Bankkorrektur · zuvor " + old.amount.toFixed(2) + " " + old.currency + " · " + old.description,
        reviewInvoiceIds: old.payment ? [old.payment.invoiceId] : old.reviewInvoiceIds },
    });
    corrected++;
  }
  return corrected;
}
