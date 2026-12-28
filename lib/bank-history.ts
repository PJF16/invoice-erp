import { createHash } from "node:crypto";
import { ApiError } from "@/lib/api-helpers";
import { cleanIban, insertBankRows } from "@/lib/bank-exclusions";
import type { Prisma } from "@/lib/generated/prisma/client";
import type { readStatement } from "@/lib/open-banking";
import { prisma } from "@/lib/prisma";

type Statement = Awaited<ReturnType<typeof readStatement>>;
type Row = Statement["rows"][number];
type Tx = Prisma.TransactionClient;
type Key = Pick<Row, "accountIban" | "bookingDate" | "currency"> & { amount: unknown };
const day = (date: Date) => date.toISOString().slice(0, 10);
const key = (row: Key) => [day(row.bookingDate), row.currency, Number(row.amount).toFixed(2)].join("/");
const ref = (text: string | null) => text?.trim().toUpperCase().replace(/\s+/g, " ") ?? "";

// Alle drei Importwege serialisieren die Prüfung und das Schreiben über dieselbe Sperre.
async function lockImports(tx: Tx) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(28122026, 1)`;
}

function range(rows: Key[]) {
  let gte = rows[0].bookingDate, lte = gte;
  for (const { bookingDate } of rows) {
    if (bookingDate < gte) gte = bookingDate;
    if (bookingDate > lte) lte = bookingDate;
  }
  return { gte, lte };
}

function indexRows<T extends Key>(rows: T[]) {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const k = key(row);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(row);
  }
  return (row: Key) => {
    const iban = cleanIban(row.accountIban);
    return (groups.get(key(row)) ?? []).filter(other =>
      !iban || !cleanIban(other.accountIban) || cleanIban(other.accountIban) === iban);
  };
}

// Reguläre Importe dürfen die Entscheidung in der historischen Vorschau nicht vorwegnehmen.
export async function filterOverlaps<T extends Key & { fingerprint: string }>(tx: Tx, rows: T[], csv: boolean) {
  await lockImports(tx);
  if (!rows.length) return { accepted: rows, held: 0 };
  const existing = await tx.bankTransaction.findMany({
    where: { bookingDate: range(rows), source: csv ? "OPEN_BANKING" : "ELBA_CSV" },
    select: { accountIban: true, bookingDate: true, amount: true, currency: true },
  });
  const fingerprints = rows.map(r => r.fingerprint);
  const already = await tx.bankTransaction.findMany({
    where: { OR: [
      { fingerprint: { in: fingerprints } },
      ...(csv ? [{ csvFingerprint: { in: fingerprints } }] : []),
    ] }, select: { fingerprint: true, csvFingerprint: true },
  });
  const known = new Set(already.map(r => r.fingerprint));
  const archived = new Set(already.map(r => r.csvFingerprint));
  const candidates = indexRows(existing);
  let held = 0;
  const accepted = rows.filter(row => {
    if (known.has(row.fingerprint) || (csv && archived.has(row.fingerprint))) return false;
    if (!candidates(row).length) return true;
    held++;
    return false;
  });
  return { accepted, held };
}

async function plan(tx: Tx, statement: Statement) {
  const rows = [...statement.rows].sort((a,b) => a.fingerprint.localeCompare(b.fingerprint));
  const saved = rows.length ? await tx.bankTransaction.findMany({
    where: { OR: [
      { source: "ELBA_CSV", bookingDate: range(rows) },
      { fingerprint: { in: rows.map(r => r.fingerprint) } },
    ] },
    orderBy: { id: "asc" },
    include: { payment: { select: { id: true, invoiceId: true, invoice: { select: { number: true } } } } },
  }) : [];
  const known = new Set(saved.map(r => r.fingerprint));
  const csv = saved.filter(r => r.source === "ELBA_CSV");
  const candidates = indexRows(csv);
  const incoming = indexRows(rows);
  const token = createHash("sha256").update(JSON.stringify([rows, saved])).digest("hex");
  let comparisons = 0;
  const items = rows.map(row => {
    const matches = known.has(row.fingerprint) ? [] : candidates(row);
    comparisons += matches.length;
    if (comparisons > 25000) throw new ApiError(400, "Zu viele mögliche Treffer. Bitte Zeitraum verkürzen.");
    const old = matches[0];
    const iban = cleanIban(row.counterpartyIban);
    const reference = ref(row.paymentReference);
    const certain = matches.length === 1 && incoming(old).length === 1 &&
      !old.reviewReason && !!cleanIban(row.accountIban) && cleanIban(old.accountIban) === cleanIban(row.accountIban) &&
      day(old.valueDate) === day(row.valueDate) && !!iban && iban === cleanIban(old.counterpartyIban) &&
      !!reference && reference === ref(old.paymentReference);
    const status: "known" | "new" | "review" | "merge" = known.has(row.fingerprint) ? "known" : certain ? "merge" : matches.length ? "review" : "new";
    return {
      fingerprint: row.fingerprint, status, date: day(row.bookingDate), value: day(row.valueDate),
      amount: Number(row.amount), name: row.counterpartyName, iban: row.counterpartyIban, text: row.description,
      matches: matches.map(m => ({
        id: m.id, account: m.accountIban, value: day(m.valueDate), text: m.description,
        invoice: m.payment?.invoice.number ?? null, reference: m.sourceReference, line: m.sourceRow,
      })),
    };
  });
  return { rows, csv, preview: { token, items } };
}

export type HistoryPreview = Awaited<ReturnType<typeof plan>>["preview"];
type Confirmation = { token: string; choices: Record<string, string> };

export function bankHistory(statement: Statement, userId: string, confirmation?: Confirmation) {
  return prisma.$transaction(async tx => {
    if (confirmation) {
      await lockImports(tx);
      // Auch parallele Zuordnungen und manuelle Prüfungen berücksichtigen.
      await tx.$executeRaw`LOCK TABLE "BankTransaction", "Payment" IN SHARE ROW EXCLUSIVE MODE`;
    }
    const { rows, csv, preview } = await plan(tx, statement);
    if (!confirmation) return { preview };
    if (confirmation.token !== preview.token) throw new ApiError(409, "Umsätze oder Zahlungen haben sich geändert. Bitte Vorschau neu laden.");
    const originals = new Map(csv.map(row => [row.id, row]));
    const additions = [];
    let merged = 0, preserved = 0, skipped = 0;
    for (const [i, item] of preview.items.entries()) {
      if (item.status === "known") continue;
      const row = rows[i];
      if (confirmation.choices[item.fingerprint] === "skip") { skipped++; continue; }
      const choice = item.status === "merge" ? item.matches[0].id :
        item.status === "new" ? "new" : confirmation.choices[item.fingerprint];
      if (!choice) { skipped++; continue; }
      if (choice === "new") {
        additions.push({ ...row, importedById: userId, manualOnly: true });
        continue;
      }
      const old = originals.get(choice);
      if (!old || !item.matches.some(m => m.id === choice)) {
        throw new ApiError(400, "Jeden passenden CSV-Umsatz nur einmal auswählen.");
      }
      originals.delete(choice);
      const { payment, ...original } = old;
      await tx.bankTransaction.update({
        where: { id: old.id },
        data: {
          ...row, sourceRow: null, csvFingerprint: old.fingerprint,
          csvSnapshot: JSON.parse(JSON.stringify({ original, migratedBy: userId, migratedAt: new Date() })),
          revision: { increment: 1 }, manualOnly: true,
        },
      });
      merged++;
      if (payment) preserved++;
    }
    const inserted = await insertBankRows(additions, statement.connected, tx);
    if (inserted.length !== additions.length) throw new ApiError(409, "Bitte Vorschau neu laden.");
    return { result: { merged, preserved, added: inserted.length, skipped } };
  }, { timeout: 30000 });
}
