import test from "node:test";
import assert from "node:assert/strict";

const database = process.env.TEST_DATABASE_URL;
test("Historischer Import erhält Zahlung, schützt vor Doppelimport und prüft Vorschau erneut", { skip: !database }, async () => {
  assert.match(new URL(database!).pathname, /_test$/);
  process.env.DATABASE_URL = database;
  const { prisma } = await import("../../lib/prisma");
  const { bankHistory } = await import("../../lib/bank-history");
  const { bankEntry, saveStatement } = await import("../../lib/open-banking");
  const { importElbaCsv } = await import("../../lib/bank-reconciliation");
  const tag = crypto.randomUUID();
  const account = "AT" + Date.now() + "99999";
  const user = await prisma.user.create({ data: { email: tag+"@example.com", name: tag, passwordHash: "unused" } });
  const date = new Date("2024-01-03T12:00Z");
  const csv = `03.01.2024;Auftraggeber: Test Zahlungsreferenz: RE-123 IBAN Auftraggeber: AT987;03.01.2024;77,00;EUR;${tag}`;
  const loadCsv = () => importElbaCsv(csv, account + ".csv", user.id);
  const entry = (id: string, amount: string) => ({
    ...bankEntry({ id, amount, currency: "EUR", status: "BOOK", creditDebitIndicator: "CRDT",
      bookingDate: "2024-01-03", valueDate: null, remittanceInformation: "RE-123", referenceNumber: null,
      debtorName: "Test", debtorIban: "AT987", note: null }, account)!,
    accountIban: account, accountKey: account, accountName: "Test",
  });
  const rows = [entry("one","77"), entry("two","88")];
  const statement = { rows, connected: [account], parsedRows: 2 };
  try {
    assert.equal((await loadCsv()).importedRows, 1);
    const original = await prisma.bankTransaction.findFirstOrThrow({ where: { accountKey: account } });
    const preview = (await bankHistory(statement, user.id)).preview!;
    assert.equal(preview.items.find(i => i.amount === 77)?.status, "merge");
    assert.equal(await prisma.bankTransaction.count({ where: { accountKey: account } }), 1);
    const payment = await prisma.payment.create({ data: {
      date, amount: 77, note: "Manuell abgeglichen über ELBA-CSV", bankTransaction: { connect: { id: original.id } },
      invoice: { create: { number: tag, issueDate: date, dueDate: date, status: "PAID", grossTotal: 77, paidTotal: 77,
        customer: { create: { name: tag } } } },
    } });
    await assert.rejects(bankHistory(statement, user.id, { token: preview.token, choices: {} }), /geändert/);
    const conflict = { ...statement, rows: [rows[0], entry("other","77")] };
    const manual = (await bankHistory(conflict, user.id)).preview!;
    assert.ok(manual.items.every(i => i.status === "review"));
    const choices = Object.fromEntries(manual.items.map(i => [i.fingerprint, original.id]));
    await assert.rejects(bankHistory(conflict, user.id, { token: manual.token, choices }), /einmal/);
    assert.equal((await bankHistory(conflict, user.id, { token: manual.token, choices: {} })).result?.skipped, 2);
    assert.equal((await saveStatement([rows[0]], 1, user.id)).held, 1);
    const next = (await bankHistory(statement, user.id)).preview!;
    const apply = () => bankHistory(statement, user.id, { token: next.token, choices: {} });
    const results = await Promise.allSettled([apply(), apply()]);
    assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
    const migrated = await prisma.bankTransaction.findUniqueOrThrow({ where: { id: original.id } });
    assert.equal(migrated.csvFingerprint, original.fingerprint);
    assert.equal(migrated.fingerprint, rows[0].fingerprint);
    assert.equal((await loadCsv()).importedRows, 0);
    assert.equal((await saveStatement(rows, 2, user.id)).importedRows, 0);
    assert.ok((await bankHistory(statement, user.id)).preview!.items.every(i => i.status === "known"));
    assert.deepEqual(await prisma.payment.findMany({ where: { invoiceId: payment.invoiceId } }), [payment]);
    assert.equal(await prisma.bankTransaction.count({ where: { accountKey: account } }), 2);
  } finally { await prisma.$disconnect(); }
});
