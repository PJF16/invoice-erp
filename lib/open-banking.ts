import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { OpenBankingClient, importPrivateKey, type Transaction, type CredentialsBundle } from "@open-banking-io/client";
import { z } from "zod";
import { ApiError } from "@/lib/api-helpers";
import { prisma } from "@/lib/prisma";
import { decryptSecret, encryptSecret } from "@/lib/secret-storage";
import type { openBankingImportSchema, openBankingSettingsSchema } from "@/lib/validation";

type ImportQuery = z.infer<typeof openBankingImportSchema>;

const singleton = { id: "singleton" };

export async function bankingSource() {
  const saved = await prisma.openBankingSettings.findUnique({ where: singleton, select: { id: true } });
  return saved ? "DATABASE" : process.env.OPEN_BANKING_CREDENTIALS?.trim() ? "ENV" : "NONE";
}

export async function parseBankBundle(json: string, apiKey?: string, uploaded = true) {
  try {
    const raw = JSON.parse(json);
    const bundle = z.object({
      apiBaseUrl: z.string().url(),
      apiKey: z.string().trim().min(1),
      encryptionKey: z.object({ privateKey: z.string().trim().min(1) }),
    }).parse({ ...raw, apiKey: apiKey || raw.apiKey });
    const url = new URL(bundle.apiBaseUrl);
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash ||
        (uploaded && (!["https://open-banking.io", "https://api.open-banking.io"].includes(url.origin) || url.pathname !== "/"))) {
      throw new Error();
    }
    await importPrivateKey(bundle.encryptionKey.privateKey);
    return bundle;
  } catch {
    throw new ApiError(uploaded ? 400 : 503, "Bitte die JSON-Datei von open-banking.io und den API-Schlüssel prüfen.");
  }
}

async function currentBundle() {
  const saved = await prisma.openBankingSettings.findUnique({ where: singleton });
  const config = process.env.OPEN_BANKING_CREDENTIALS?.trim();
  if (!saved && !config) throw new ApiError(503, "open-banking.io ist noch nicht eingerichtet.");
  try {
    if (saved) return await parseBankBundle(decryptSecret("open-banking", saved.credentialsEncrypted));
    const json = config!.startsWith("{") ? config! : await readFile(config!, "utf8");
    return await parseBankBundle(json, undefined, false);
  } catch {
    throw new ApiError(503, "Bitte die Zugangsdaten für open-banking.io prüfen.");
  }
}

async function withClient<T>(run: (client: OpenBankingClient) => Promise<T>, bundle?: CredentialsBundle) {
  const credentials = bundle ?? await currentBundle();
  try {
    const client = OpenBankingClient.fromBundle(credentials, {
      fetch: (url, init) => fetch(url, { ...init, cache: "no-store", redirect: "error" }),
    });
    return await run(client);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(502, "Abruf bei open-banking.io fehlgeschlagen. Bitte Zugang und Bankverbindung prüfen.");
  }
}

export async function listBankAccounts(bundle?: CredentialsBundle) {
  const accounts = await withClient((client) => client.getAccounts(), bundle);
  const starts = await prisma.openBankingAccount.findMany({ where: { accountId: { in: accounts.map((a) => a.id) } } });
  const dates = new Map(starts.map((row) => [row.accountId, row.importFrom.toISOString().slice(0, 10)]));
  return accounts.map((account) => ({
    id: account.id,
    name: account.displayName || account.accountName || account.ownerName || account.aspspName,
    bank: account.aspspName,
    iban: account.iban,
    currency: account.currency,
    needsReconnect: account.needsReconnect,
    importFrom: dates.get(account.id) ?? null,
  }));
}

export async function saveBankSettings(input: z.infer<typeof openBankingSettingsSchema>) {
  if ("credentials" in input) {
    const bundle = await parseBankBundle(input.credentials, input.apiKey);
    const accounts = await listBankAccounts(bundle);
    const credentialsEncrypted = encryptSecret("open-banking", JSON.stringify(bundle));
    await prisma.openBankingSettings.upsert({
      where: singleton, create: { ...singleton, credentialsEncrypted }, update: { credentialsEncrypted },
    });
    return { source: "DATABASE", accounts };
  }
  const accounts = await listBankAccounts();
  const updates = new Map(input.accounts.map((a) => [a.accountId, a.importFrom]));
  if (updates.size !== input.accounts.length || input.accounts.some((a) => !accounts.some((b) => b.id === a.accountId && b.currency === "EUR"))) {
    throw new ApiError(400, "Bitte die Kontoliste aktualisieren und jedes EUR-Konto nur einmal angeben.");
  }
  await prisma.$transaction(input.accounts.map(({ accountId, importFrom }) => {
    if (!importFrom) return prisma.openBankingAccount.deleteMany({ where: { accountId } });
    const data = { importFrom: new Date(importFrom) };
    return prisma.openBankingAccount.upsert({ where: { accountId }, create: { accountId, ...data }, update: data });
  }));
  return {
    source: await bankingSource(),
    accounts: accounts.map((a) => updates.has(a.id) ? { ...a, importFrom: updates.get(a.id) } : a),
  };
}

export async function clearBankSettings() {
  await prisma.openBankingSettings.deleteMany({ where: singleton });
  return { source: await bankingSource() };
}

type Entry = Pick<Transaction, "id" | "creditDebitIndicator" | "currency" | "status" | "bookingDate" |
  "valueDate" | "amount" | "remittanceInformation" | "referenceNumber" | "note" | "debtorName" | "debtorIban">;

export function bankEntry(row: Entry, accountId: string) {
  if (row.creditDebitIndicator !== "CRDT" || row.currency !== "EUR") return null;
  if (row.status && !["BOOK", "BOOKED"].includes(row.status.toUpperCase())) return null;
  if (!row.id || !z.iso.date().safeParse(row.bookingDate).success ||
      (row.valueDate && !z.iso.date().safeParse(row.valueDate).success) ||
      !/^\d+(?:\.\d{1,2}0*)?$/.test(row.amount) || Number(row.amount) <= 0 || Number(row.amount) >= 1e10) {
    throw new ApiError(502, "Unvollständiger oder ungültiger Zahlungseingang bei open-banking.io.");
  }
  return {
    source: "OPEN_BANKING",
    sourceReference: row.id,
    fingerprint: createHash("sha256").update(JSON.stringify(["OPEN_BANKING", accountId, row.id])).digest("hex"),
    bookingDate: new Date(row.bookingDate + "T12:00:00Z"),
    valueDate: new Date((row.valueDate || row.bookingDate) + "T12:00:00Z"),
    amount: row.amount,
    currency: row.currency,
    description: [row.remittanceInformation, row.referenceNumber, row.note].filter(Boolean).join(" · ") || "Überweisung",
    paymentReference: row.remittanceInformation || row.referenceNumber || row.note || null,
    counterpartyName: row.debtorName,
    counterpartyIban: row.debtorIban,
  };
}

export async function readStatement(client: Pick<OpenBankingClient, "getAccounts" | "getTransactions">, query: ImportQuery) {
  const { accountId, from, to } = query;
  const account = (await client.getAccounts()).find((a) => a.id === accountId);
  if (!account) throw new ApiError(404, "Bankkonto nicht gefunden");
  if (account.currency !== "EUR") throw new ApiError(400, "Bitte ein EUR-Konto auswählen");
  const rows = [];
  let offset = 0;
  while (true) {
    const page = await client.getTransactions(accountId, { from, to, limit: 100, offset });
    if (page.total > 10000 || offset + page.items.length > 10000) throw new ApiError(400, "Bitte den Zeitraum verkleinern (maximal 10.000 Umsätze).");
    for (const item of page.items) {
      const entry = bankEntry(item, accountId);
      if (entry && item.bookingDate! >= from && item.bookingDate! <= to) rows.push({ ...entry, accountIban: account.iban });
    }
    offset += page.items.length;
    if (offset >= page.total) break;
    if (!page.items.length) throw new ApiError(502, "Unvollständiger Kontoauszug bei open-banking.io.");
  }
  return { rows, parsedRows: offset };
}

export async function limitImportRange(query: ImportQuery) {
  const settings = await prisma.openBankingAccount.findUnique({ where: { accountId: query.accountId } });
  const start = settings?.importFrom.toISOString().slice(0, 10);
  if (!start || query.from >= start) return query;
  if (query.to < start) throw new ApiError(400, "Der Zeitraum liegt vor dem Importbeginn dieses Kontos.");
  return { ...query, from: start };
}

export async function importBankAccount(input: ImportQuery, userId: string) {
  const query = await limitImportRange(input);
  const { rows, parsedRows } = await withClient((client) => readStatement(client, query));
  return saveStatement(rows, parsedRows, userId);
}

export async function saveStatement(rows: Awaited<ReturnType<typeof readStatement>>["rows"], parsedRows: number, userId: string) {
  const { count } = await prisma.bankTransaction.createMany({
    data: rows.map((row) => ({ ...row, importedById: userId })),
    skipDuplicates: true,
  });
  return { parsedRows, incomingRows: rows.length, importedRows: count, duplicateRows: rows.length - count, automaticMatches: 0, unresolved: count };
}
