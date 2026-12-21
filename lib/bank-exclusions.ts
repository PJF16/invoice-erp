import { prisma } from "@/lib/prisma";
import type { BankExclusionRule, Prisma } from "@/lib/generated/prisma/client";

type Rule = Pick<BankExclusionRule, "field" | "value" | "accountKey">;
type Details = {
  accountKey: string;
  counterpartyIban?: string | null;
  counterpartyName?: string | null;
  description: string;
  paymentReference?: string | null;
};

export const cleanIban = (iban?: string | null) => iban?.replace(/\s/g, "").toUpperCase() ?? "";
const fold = (text: string) => text.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();

export function exclusionReason(row: Details, rules: Rule[], own: Set<string>) {
  const iban = cleanIban(row.counterpartyIban);
  if (iban && (iban === row.accountKey || own.has(iban))) return "Eigenüberweisung · eigenes Konto";
  const text = fold([row.description, row.paymentReference].join(" "));
  if (/\b(eigenüberweisung|eigenueberweisung|eigenübertrag|eigenuebertrag)\b/.test(text)) {
    return "Eigenüberweisung · Buchungstext";
  }
  for (const rule of rules) {
    if (rule.accountKey && rule.accountKey !== row.accountKey) continue;
    if (rule.field === "IBAN" && iban === rule.value) return "Gegenkonto · " + rule.value;
    if (rule.field === "NAME" && fold(row.counterpartyName ?? "").includes(fold(rule.value))) return "Name · " + rule.value;
    if (rule.field === "TEXT" && text.includes(fold(rule.value))) return "Buchungstext · " + rule.value;
  }
  return null;
}

async function exclusions(connected: (string | null)[] = [], db: Prisma.TransactionClient = prisma) {
  const [rules, company, accounts] = await Promise.all([
    db.bankExclusionRule.findMany({ orderBy: { createdAt: "asc" } }),
    db.companySettings.findUnique({ where: { id: "singleton" }, select: { iban: true } }),
    db.bankTransaction.groupBy({ by: ["accountKey"] }),
  ]);
  const own = new Set([cleanIban(company?.iban), ...connected.map(cleanIban), ...accounts.map((a) => a.accountKey)]);
  return (row: Details) => exclusionReason(row, rules, own);
}

type ImportRow = Prisma.BankTransactionCreateManyInput & Details;

export async function insertBankRows(rows: ImportRow[], connected: (string | null)[] = [], db: Prisma.TransactionClient = prisma) {
  if (!rows.length) return [];
  const reasonFor = await exclusions(connected, db);
  return db.bankTransaction.createManyAndReturn({
    data: rows.map((row) => {
      const exclusionReason = reasonFor(row);
      return { ...row, exclusionReason, ignoredAt: exclusionReason ? new Date() : null };
    }),
    skipDuplicates: true,
    select: { fingerprint: true, amount: true, ignoredAt: true },
  });
}

// Offene Umsätze nach Regeländerungen prüfen. Manuell wieder geöffnete Einträge bleiben offen.
export async function applyBankExclusions(fingerprints?: string[], connected: (string | null)[] = []) {
  const reasonFor = await exclusions(connected);
  const where: Prisma.BankTransactionWhereInput = {
    payment: null, ignoredAt: null, reviewReason: null, exclusionOverride: false,
    ...(fingerprints ? { fingerprint: { in: fingerprints } } : {}),
  };
  let cursor = "";
  let count = 0;
  while (true) {
    const rows = await prisma.bankTransaction.findMany({
      where: { ...where, id: { gt: cursor } }, orderBy: { id: "asc" }, take: 500,
      select: { id: true, accountKey: true, counterpartyIban: true, counterpartyName: true, description: true, paymentReference: true },
    });
    if (!rows.length) return count;
    const groups = new Map<string, string[]>();
    for (const row of rows) {
      const reason = reasonFor(row);
      if (!reason) continue;
      if (!groups.has(reason)) groups.set(reason, []);
      groups.get(reason)!.push(row.id);
    }
    for (const [exclusionReason, ids] of groups) {
      const result = await prisma.bankTransaction.updateMany({
        where: { id: { in: ids }, payment: null, ignoredAt: null, reviewReason: null, exclusionOverride: false },
        data: { ignoredAt: new Date(), exclusionReason },
      });
      count += result.count;
    }
    if (rows.length < 500) return count;
    cursor = rows.at(-1)!.id;
  }
}

export async function removeBankRule(id: string) {
  return prisma.$transaction(async (tx) => {
    const rule = await tx.bankExclusionRule.delete({ where: { id } });
    const reasonFor = await exclusions([], tx);
    const reason = ({ IBAN: "Gegenkonto", NAME: "Name", TEXT: "Buchungstext" } as Record<string, string>)[rule.field] + " · " + rule.value;
    const where = { payment: null, exclusionReason: reason, exclusionOverride: false, accountKey: rule.accountKey || undefined };
    const rows = await tx.bankTransaction.findMany({ where });
    let reopened = 0;
    for (const row of rows) {
      const replacement = reasonFor(row);
      if (replacement === reason) continue;
      const result = await tx.bankTransaction.updateMany({
        where: { ...where, id: row.id },
        data: replacement ? { exclusionReason: replacement } : { exclusionReason: null, ignoredAt: null, manualOnly: true },
      });
      if (!replacement) reopened += result.count;
    }
    return reopened;
  }, { isolationLevel: "Serializable", timeout: 30000 });
}
