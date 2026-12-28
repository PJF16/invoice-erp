import type { OpenBankingClient } from "@open-banking-io/client";
import { prisma } from "@/lib/prisma";
import { ApiError } from "@/lib/api-helpers";
import { bankingSource, readStatement, saveStatement, withClient } from "@/lib/open-banking";
import { autoReconcile } from "@/lib/bank-reconciliation";

const DAY = 86_400_000;
const singleton = { id: "singleton" };
const iso = (date: Date) => date.toISOString().slice(0, 10);
type Client = Pick<OpenBankingClient, "getAccounts" | "sync" | "getTransactions">;

export function bankDay(now: Date) {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Vienna" }).format(now);
}

// Ohne explizites Startdatum bleibt der erste Abrufbeginn dauerhaft erhalten.
// Auch verspätete Buchungen und Änderungen früherer Tage erneut lesen.
export function firstImportDay(today: Date, start: Date | null, historyFrom?: Date) {
  return start ?? historyFrom ?? new Date(today.getTime() - 29 * DAY);
}

async function syncAccount(client: Client, accountId: string, today: Date) {
  const where = { accountId };
  const [settings, cursor] = await Promise.all([
    prisma.openBankingAccount.findUnique({ where }),
    prisma.bankSyncCursor.findUnique({ where }),
  ]);
  const startDate = settings?.importFrom ?? null;
  const previous = cursor?.startDate?.getTime() === startDate?.getTime() ? cursor?.through : undefined;
  const historyFrom = firstImportDay(today, startDate, previous ? cursor?.historyFrom ?? firstImportDay(previous, null) : undefined);
  if (historyFrom > today) return { imported: 0, held: 0, fingerprints: [] };
  if (!previous || previous < today) await client.sync(accountId);
  let imported = 0;
  let held = 0;
  const fingerprints: string[] = [];
  for (let from = historyFrom; from <= today;) {
    const to = new Date(Math.min(today.getTime(), from.getTime() + 29 * DAY));
    const statement = await readStatement(client, { accountId, from: iso(from), to: iso(to) });
    const result = await saveStatement(statement.rows, statement.parsedRows, null, statement.connected);
    imported += result.importedRows;
    held += result.held;
    fingerprints.push(...statement.rows.map((row) => row.fingerprint));
    from = new Date(to.getTime() + DAY);
  }
  const data = { startDate, through: today, historyFrom };
  await prisma.bankSyncCursor.upsert({ where, create: { accountId, ...data }, update: data });
  return { imported, held, fingerprints };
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
  let held = 0;
  let matched = 0;
  const failures: string[] = [];
  let error: string | null = null;
  try {
    const run = async (client: Client) => {
      const accounts = await client.getAccounts();
      const eur = accounts.filter((a) => a.currency === "EUR");
      if (!eur.length) throw new ApiError(400, "Kein EUR-Konto gefunden.");
      const fingerprints: string[] = [];
      for (const [index, account] of eur.entries()) {
        try {
          if (account.needsReconnect) throw new ApiError(400, "Bitte die Bankverbindung erneuern.");
          const result = await syncAccount(client, account.id, today);
          imported += result.imported;
          held += result.held;
          fingerprints.push(...result.fingerprints);
        } catch (cause) {
          const bank = account.aspspName || `EUR-Konto ${index + 1}`;
          const reason = cause instanceof ApiError ? cause.message : "Synchronisierung fehlgeschlagen.";
          failures.push(`${bank}: ${reason}`);
        }
      }
      // Erst nach vollständigem Abruf aller Konten über konkurrierende Eingänge entscheiden.
      if (!failures.length) matched = await autoReconcile(fingerprints, null, accounts.map((a) => a.iban));
    };
    if (testClient) await run(testClient);
    else await withClient(run);
    if (failures.length) error = failures.join(" ") + " Automatische Zuordnung bis zum nächsten vollständigen Abruf ausgesetzt.";
  } catch (cause) {
    error = cause instanceof ApiError ? cause.message : "Bankabgleich fehlgeschlagen.";
  }
  const warning = held ? held + " mögliche CSV-Duplikate ausgelassen. Bitte unter Einstellungen → Open Banking → Historische Umsätze prüfen." : null;
  await prisma.bankReconciliationRun.updateMany({
    where: { ...singleton, claimedAt: now },
    data: { claimedAt: null, finishedAt: new Date(), completedDay: error ? undefined : today, imported, matched, error: error ?? warning },
  });
  if (error) console.warn("Scheduler:", error);
  return { imported, matched, error };
}
