import type { OpenBankingClient } from "@open-banking-io/client";
import { prisma } from "@/lib/prisma";
import { bankingSource, readStatement, saveStatement, withClient } from "@/lib/open-banking";
import { autoReconcile } from "@/lib/bank-reconciliation";

const DAY = 86_400_000;
const singleton = { id: "singleton" };
const iso = (date: Date) => date.toISOString().slice(0, 10);
type Client = Pick<OpenBankingClient, "getAccounts" | "sync" | "getTransactions">;

export function bankDay(now: Date) {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Vienna" }).format(now);
}

export function firstImportDay(today: Date, start: Date | null, previous?: Date) {
  if (!previous) return start ?? new Date(today.getTime() - 29 * DAY);
  return new Date(Math.max(start?.getTime() ?? 0, previous.getTime() - 6 * DAY));
}

async function syncAccount(client: Client, accountId: string, today: Date, userId: string) {
  const where = { accountId };
  const [settings, cursor] = await Promise.all([
    prisma.openBankingAccount.findUnique({ where }),
    prisma.bankSyncCursor.findUnique({ where }),
  ]);
  const startDate = settings?.importFrom ?? null;
  const previous = cursor?.startDate?.getTime() === startDate?.getTime() ? cursor?.through : undefined;
  if (previous && previous >= today) return;
  const from = firstImportDay(today, startDate, previous);
  if (from > today) return;
  await client.sync(accountId);
  const statement = await readStatement(client, { accountId, from: iso(from), to: iso(today) });
  const result = await saveStatement(statement.rows, statement.parsedRows, userId, statement.connected);
  const matched = await autoReconcile(statement.rows.map((row) => row.fingerprint), userId, statement.connected);
  const data = { startDate, through: today };
  await prisma.bankSyncCursor.upsert({ where, create: { accountId, ...data }, update: data });
  return { imported: result.importedRows, matched };
}

// Die Sperre gilt über Prozessgrenzen hinweg und verfällt nach einem Serverabbruch.
// Die Bankaufrufe laufen außerhalb einer Datenbanktransaktion.
export async function runDailyBankReconciliation(now = new Date(), testClient?: Client) {
  if (!testClient && await bankingSource() === "NONE") return;
  const today = new Date(bankDay(now));
  await prisma.bankReconciliationRun.createMany({ data: [singleton], skipDuplicates: true });
  const claim = await prisma.bankReconciliationRun.updateMany({
    where: {
      ...singleton,
      AND: [
        { OR: [{ completedDay: null }, { completedDay: { lt: today } }] },
        { OR: [{ claimedAt: null }, { claimedAt: { lt: new Date(now.getTime() - 45 * 60_000) } }] },
      ],
    },
    data: { claimedAt: now },
  });
  if (!claim.count) return;
  let imported = 0;
  let matched = 0;
  let failed = 0;
  let error: string | null = null;
  try {
    const admin = await prisma.user.findFirstOrThrow({ where: { role: "ADMIN" }, orderBy: { createdAt: "asc" }, select: { id: true } });
    const run = async (client: Client) => {
      for (const account of await client.getAccounts()) {
        if (account.currency !== "EUR") continue;
        try {
          const result = await syncAccount(client, account.id, today, admin.id);
          imported += result?.imported ?? 0;
          matched += result?.matched ?? 0;
        } catch {
          failed++;
        }
      }
    };
    if (testClient) await run(testClient);
    else await withClient(run);
    if (failed) error = `Abgleich für ${failed === 1 ? "ein Konto" : failed + " Konten"} fehlgeschlagen. Bitte die Bankverbindung prüfen.`;
  } catch {
    error = "Bankabgleich fehlgeschlagen. Bitte die Zugangsdaten prüfen.";
  }
  await prisma.bankReconciliationRun.updateMany({
    where: { ...singleton, claimedAt: now },
    data: { claimedAt: null, finishedAt: new Date(), completedDay: error ? undefined : today, imported, matched, error },
  });
  if (error) console.warn("Scheduler:", error);
  return { imported, matched, error };
}
