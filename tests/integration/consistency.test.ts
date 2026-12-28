import test from "node:test";
import type { Account, Transaction } from "@open-banking-io/client";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

const database = process.env.TEST_DATABASE_URL;
test("PostgreSQL: Parallelität, Storno und wiederkehrende Rechnungen", { skip: !database }, async (t) => {
  assert.match(new URL(database!).pathname, /_test$/, "Nur eine ausdrücklich benannte Testdatenbank verwenden");
  process.env.DATABASE_URL = database;
  const { prisma } = await import("../../lib/prisma");
  const { bookMovement } = await import("../../lib/movements");
  const { createDraftInvoice, finalizeInvoice, createStornoInvoice, correctInvoiceRecipient } = await import("../../lib/invoices");
  const { recordPayment, settleFully, deletePayment } = await import("../../lib/payments");
  const { generateInvoiceFromTemplate, runDueRecurringInvoices } = await import("../../lib/recurring");
  const { retryPendingRecurringDeliveries, sendInvoiceEmail } = await import("../../lib/mailer");
  const { createDeliveryNote } = await import("../../lib/delivery-notes");
  const { runDueExportSchedules } = await import("../../lib/export-schedule");
  const { businessDay, addInterval } = await import("../../lib/dates");
  const tag = crypto.randomUUID();
  const user = await prisma.user.create({ data: { email: `${tag}@example.com`, name: "Regression", passwordHash: "unused", role: "ADMIN" } });
  const warehouse = await prisma.warehouse.create({ data: { name: `Test ${tag}` } });
  const customer = await prisma.customer.create({ data: { name: `Test ${tag.replaceAll("-", "")}` } });
  const item = await prisma.item.create({ data: { name: `Test ${tag}` } });
  const movementInput = { itemId: item.id, warehouseId: warehouse.id, userId: user.id };
  const base = { customerId: customer.id, issueDate: new Date("2026-09-01"), dueDate: new Date("2026-09-15"), deliveryDate: new Date("2026-09-01"), servicePeriodStart: new Date("2026-09-01"), servicePeriodEnd: new Date("2026-09-30"), taxTreatment: "STANDARD" as const, lines: [{ description: "Wartung", quantity: 1, unit: "Monat", unitPrice: 100, taxRate: 20, supplyKind: "SERVICE" as const }] };
  const newInvoice = async () => { const draft = await createDraftInvoice(base); return finalizeInvoice(draft.id, user.id); };
  try {
    await t.test("Empfänger berichtigen, Vorgänger sichern und parallele Änderungen abweisen", async () => {
      const draft = await createDraftInvoice(base);
      const input = { revision: 0, customerName: "Test GmbH", customerAddress: "Testweg 1\n1010 Wien", customerUid: "ATU12345678" };
      const correct = () => correctInvoiceRecipient(draft.id, input, user.id);
      await assert.rejects(correct(), /nicht berichtigt/);
      const invoice = await finalizeInvoice(draft.id, user.id);
      const results = await Promise.allSettled([correct(), correct()]);
      assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
      await assert.rejects(correct(), /inzwischen geändert/);
      const updated = await prisma.invoice.findUniqueOrThrow({
        where: { id: draft.id }, include: { recipientHistory: true, customer: true, lines: true },
      });
      assert.equal(updated.recipientHistory.length, 1);
      assert.equal(updated.recipientHistory[0].customerName, customer.name);
      assert.equal(updated.recipientHistory[0].changedById, user.id);
      assert.equal(updated.customerUid, input.customerUid);
      assert.equal(updated.customer.uid, null);
      assert.equal(updated.number, invoice.number);
      assert.equal(Number(updated.grossTotal), 120);
      const { renderInvoicePdf } = await import("../../lib/invoice-pdf");
      const { getSettings } = await import("../../lib/settings");
      assert.ok((await renderInvoicePdf(updated, await getSettings())).length > 1000);
      await settleFully(invoice.id, user.id);
      await correctInvoiceRecipient(invoice.id, { ...input, revision: 1, customerName: "Test AG" }, user.id);
      const paid = await prisma.invoice.findUniqueOrThrow({ where: { id: invoice.id } });
      assert.equal(paid.status, "PAID");
      assert.equal(Number(paid.paidTotal), 120);
      const storno = await createStornoInvoice(invoice.id, user.id);
      assert.equal(storno.customerName, "Test AG");
      await assert.rejects(correct(), /nicht berichtigt/);
      await assert.rejects(correctInvoiceRecipient(storno.id, input, user.id), /nicht berichtigt/);
    });
    await t.test("Reverse Charge übernimmt nur den Nachweis der korrigierten UID", async () => {
      const company = await prisma.customer.create({ data: { name: tag, countryCode: "DE", customerType: "BUSINESS" } });
      const draft = await createDraftInvoice({ ...base, customerId: company.id, taxTreatment: "REVERSE_CHARGE" });
      const invoice = await finalizeInvoice(draft.id, user.id, { acknowledgeUidWarning: true });
      const verification = await prisma.vatVerification.create({
        data: { customerId: company.id, countryCode: "DE", vatNumber: "123456789", status: "VALID" },
      });
      const input = { revision: 0, customerName: company.name, customerAddress: "Berlin", customerUid: "DE987654321" };
      await assert.rejects(correctInvoiceRecipient(invoice.id, input, user.id), /VIES/);
      await correctInvoiceRecipient(invoice.id, { ...input, customerUid: "DE123456789" }, user.id);
      const updated = await prisma.invoice.findUniqueOrThrow({ where: { id: invoice.id }, include: { recipientHistory: true } });
      assert.equal(updated.vatVerificationId, verification.id);
      assert.equal(updated.uidCheckOverrideReason, null);
      assert.ok(updated.recipientHistory[0].uidCheckOverrideReason);
    });
    await t.test("gleichzeitige erstmalige Eingänge gehen nicht verloren", async () => {
      await Promise.all(Array.from({ length: 10 }, () => bookMovement({ ...movementInput, type: "IN", quantity: 1 })));
      assert.equal((await prisma.stock.findUniqueOrThrow({ where: { itemId_warehouseId: { itemId: item.id, warehouseId: warehouse.id } } })).quantity, 10);
    });
    await t.test("Überverkauf verhindern und Bewegungen konsistent halten", async () => {
      const results = await Promise.allSettled(Array.from({ length: 10 }, () => bookMovement({ ...movementInput, type: "OUT", quantity: 2 })));
      assert.equal(results.filter((r) => r.status === "fulfilled").length, 5);
      assert.equal((await prisma.stock.findFirstOrThrow({ where: { itemId: item.id } })).quantity, 0);
      assert.equal(await prisma.movement.count({ where: { itemId: item.id, type: "OUT" } }), 5);
    });
    await t.test("gleichzeitige Teilzahlungen ergeben den vollständigen Saldo", async () => {
      const invoice = await newInvoice();
      await Promise.all([60, 60].map((amount) => recordPayment(invoice.id, { amount, date: new Date(), method: "BANK_TRANSFER" }, user.id)));
      const actual = await prisma.invoice.findUniqueOrThrow({ where: { id: invoice.id } });
      assert.equal(Number(actual.paidTotal), 120); assert.equal(actual.status, "PAID");
      const payment = await prisma.payment.findFirstOrThrow({ where: { invoiceId: invoice.id } });
      await deletePayment(payment.id);
      assert.equal(Number((await prisma.invoice.findUniqueOrThrow({ where: { id: invoice.id } })).paidTotal), 60);
    });
    await t.test("Bankumsatz nur einmal importieren und trotz paralleler Bestätigung nur einmal buchen", async () => {
      const { bankEntry, saveStatement } = await import("../../lib/open-banking");
      const { reconcileBankTransaction, getReconciliationData } = await import("../../lib/bank-reconciliation");
      const invoice = await newInvoice();
      const entry = bankEntry({
        id: tag, currency: "EUR", amount: "60.00", creditDebitIndicator: "CRDT", status: "BOOK",
        bookingDate: "2026-09-10", valueDate: null, remittanceInformation: invoice.number, referenceNumber: null,
        debtorName: customer.name, debtorIban: null, note: null,
      }, "account")!;
      const rows = [{ ...entry, accountIban: null }];
      const imports = await Promise.all([1, 2].map(() => saveStatement(rows, 1, user.id)));
      assert.equal(imports.reduce((sum, item) => sum + item.importedRows, 0), 1);
      const bank = await prisma.bankTransaction.findUniqueOrThrow({ where: { fingerprint: entry.fingerprint } });
      const data = await getReconciliationData();
      assert.equal(data.transactions.find((t) => t.id === bank.id)?.suggestions[0]?.invoiceId, invoice.id);
      const results = await Promise.allSettled([1, 2].map(() => reconcileBankTransaction(bank.id, invoice.id, user.id)));
      assert.equal(results.filter((item) => item.status === "fulfilled").length, 1);
      const payment = await prisma.payment.findUniqueOrThrow({ where: { bankTransactionId: bank.id } });
      assert.match(payment.note!, /open-banking/);
      assert.equal(Number((await prisma.invoice.findUniqueOrThrow({ where: { id: invoice.id } })).paidTotal), 60);
      await settleFully(invoice.id, user.id);
      const other = await prisma.bankTransaction.create({ data: { ...entry, fingerprint: tag, importedById: user.id } });
      await assert.rejects(reconcileBankTransaction(other.id, invoice.id, user.id), /offenen Betrag/);
    });
    await t.test("Tageslauf synchronisiert einmal, wiederholt nur fehlgeschlagene Konten und respektiert Korrekturen", async () => {
      const { runDailyBankReconciliation } = await import("../../lib/bank-schedule");
      const invoice = await newInvoice();
      const a = crypto.randomUUID(), b = crypto.randomUUID();
      const ids: string[] = [];
      const fromDates: string[] = [];
      const client = {
        getAccounts: async () => [a, b].map((id) => ({ id, currency: "EUR", aspspName: id === b ? "Revolut" : "Testbank" } as Account)),
        sync: async (id: string) => {
          ids.push(id);
          return { newTransactions: 1, totalFetched: 1 };
        },
        getTransactions: async (id: string, page?: { from?: string }) => {
          fromDates.push(page!.from!);
          const items = id === a ? [{
            id: a, currency: "EUR", amount: "120.00", creditDebitIndicator: "CRDT", status: "BOOK",
            bookingDate: "2026-10-10", remittanceInformation: invoice.number, debtorName: customer.name,
          } as Transaction] : [{
            id: b, currency: "EUR", amount: ids.length === 2 ? "0.001" : "0.00",
            creditDebitIndicator: "DBIT", status: "BOOK", bookingDate: "2026-10-10",
          } as Transaction];
          return { items, upcoming: [], total: items.length, upcomingAsOf: null };
        },
      };
      const now = new Date("2026-10-10T12:00Z");
      await prisma.bankReconciliationRun.deleteMany({ where: { id: "singleton" } });
      await prisma.openBankingAccount.create({ data: { accountId: a, importFrom: new Date("2026-10-01") } });
      const results = await Promise.all([1, 2].map(() => runDailyBankReconciliation(now, client)));
      assert.equal(results.filter(Boolean).length, 1);
      assert.equal(results.find(Boolean)?.matched, 0);
      assert.match(results.find(Boolean)?.error ?? "", /Revolut: Unvollständiger oder ungültiger Umsatz/);
      assert.equal(fromDates[0], "2026-10-01");
      assert.deepEqual(ids, [a, b]);
      assert.deepEqual(await runDailyBankReconciliation(now, client), { imported: 0, matched: 1, error: null });
      assert.equal(await runDailyBankReconciliation(now, client), undefined);
      assert.deepEqual(ids, [a, b, b]);
      const payment = await prisma.payment.findFirstOrThrow({ where: { invoiceId: invoice.id } });
      assert.match(payment.note!, /Automatisch/);
      assert.equal(payment.userId, null);
      assert.equal(payment.automatic, true);
      assert.equal((await prisma.invoice.findUniqueOrThrow({ where: { id: invoice.id } })).status, "PAID");
      await deletePayment(payment.id);
      const next = await runDailyBankReconciliation(new Date("2026-10-11T12:00Z"), client);
      assert.equal(next?.imported, 0);
      assert.equal(next?.matched, 0);
      assert.equal(await prisma.payment.count({ where: { invoiceId: invoice.id } }), 0);
    });
    await t.test("Verspätete Buchung vor dem bisherigen Sieben-Tage-Fenster nachholen", async () => {
      const { runDailyBankReconciliation } = await import("../../lib/bank-schedule");
      const invoice = await newInvoice();
      const id = crypto.randomUUID();
      const client = {
        getAccounts: async () => [{ id, currency: "EUR" } as Account],
        sync: async () => ({ newTransactions: 1, totalFetched: 1 }),
        getTransactions: async (_id: string, page?: { from?: string; to?: string }) => {
          const bookingDate = "2026-10-01";
          const items = page!.from! <= bookingDate && page!.to! >= bookingDate ? [{
            id, currency: "EUR", amount: "120.00", creditDebitIndicator: "CRDT", status: "BOOK",
            bookingDate, remittanceInformation: invoice.number, debtorName: customer.name,
          } as Transaction] : [];
          return { items, upcoming: [], total: items.length, upcomingAsOf: null };
        },
      };
      await prisma.bankSyncCursor.create({ data: {
        accountId: id, historyFrom: new Date("2026-09-10"), through: new Date("2026-10-11"),
      } });
      const result = await runDailyBankReconciliation(new Date("2026-10-12T12:00Z"), client);
      assert.equal(result?.matched, 1);
      assert.equal((await prisma.invoice.findUniqueOrThrow({ where: { id: invoice.id } })).status, "PAID");
    });
    await t.test("Kontoübersicht filtert beide Richtungen und schützt Eigenüberweisungen, verbuchte Zahlungen und Ausnahmen", async () => {
      const { importElbaCsv, reopenBankTransaction, reconcileBankTransaction, autoReconcile } = await import("../../lib/bank-reconciliation");
      const { bankOverview } = await import("../../lib/bank-overview");
      const { bankFilterSchema } = await import("../../lib/validation");
      const { applyBankExclusions } = await import("../../lib/bank-exclusions");
      const invoice = await newInvoice();
      const account = "AT" + Date.now() + "10000";
      const csv = [
        ["Auftraggeber: " + customer.name + " Zahlungsreferenz: " + invoice.number + " IBAN Auftraggeber: " + account, "120,00"],
        ["Empfänger: Vermieter Verwendungszweck: Miete", "-40,00"],
        ["Auftraggeber: Interner Transfer", "30,00"],
        ["Auftraggeber: " + customer.name + " Zahlungsreferenz: " + invoice.number, "120,00"],
      ].map(([text, amount], index) => `02.10.2026;"${text}";02.10.2026;${amount};EUR;${tag}-${index}`).join("\n");
      const result = await importElbaCsv(csv, account + ".csv", user.id);
      assert.equal(result.automaticMatches, 1);
      const overview = (filters = {}) => bankOverview(bankFilterSchema.parse({ account, ...filters }));
      const all = await overview({ from: "2026-10-02", to: "2026-10-02" });
      assert.equal(all.total, 4);
      assert.equal(all.incoming, 270);
      assert.equal(all.outgoing, -40);
      assert.equal((await overview({ direction: "OUT" })).incoming, 0);
      assert.equal((await overview({ status: "UNBOOKED" })).total, 3);
      assert.equal((await overview({ status: "BOOKED" })).total, 1);
      assert.equal((await overview({ status: "OPEN" })).total, 1);
      assert.equal((await overview({ q: "miete" })).total, 1);
      const [own] = (await overview({ status: "EXCLUDED" })).transactions;
      assert.match(own.exclusionReason!, /Eigenüberweisung/);
      await assert.rejects(reconcileBankTransaction(own.id, invoice.id, user.id), /ignorierten/);
      await prisma.bankExclusionRule.create({ data: { accountKey: account, field: "NAME", value: "interner" } });
      await applyBankExclusions();
      assert.equal((await overview({ status: "EXCLUDED" })).total, 2);
      const [internal] = (await overview({ q: "interner" })).transactions;
      await reopenBankTransaction(internal.id);
      const { fingerprint } = await prisma.bankTransaction.findUniqueOrThrow({ where: { id: internal.id } });
      await autoReconcile([fingerprint], user.id);
      assert.equal((await overview({ status: "OPEN" })).total, 1);
      await reconcileBankTransaction(internal.id, (await newInvoice()).id, user.id);
      await applyBankExclusions();
      assert.equal((await overview({ status: "BOOKED" })).total, 2);
      assert.equal((await importElbaCsv(csv, account + ".csv", user.id)).importedRows, 0);
    });
    await t.test("Überzahlung und doppelte manuelle Erfassung trotz paralleler Anfragen ablehnen", async () => {
      const invoice = await newInvoice();
      const pay = (amount: number) => recordPayment(invoice.id, { amount, date: new Date(), method: "BANK_TRANSFER" }, user.id);
      await assert.rejects(pay(120.01), /offenen Betrag/);
      const results = await Promise.allSettled([pay(120), pay(120)]);
      assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
      await assert.rejects(pay(1), /offenen Betrag/);
    });
    await t.test("Kontenübergreifende Konkurrenz blockiert automatische Buchung und Mahnung", async () => {
      const { autoReconcile } = await import("../../lib/bank-reconciliation");
      const { reminderBankCheck } = await import("../../lib/reminders");
      const invoice = await newInvoice();
      const rows = await Promise.all(["a", "b"].map((accountKey) => prisma.bankTransaction.create({ data: {
        accountKey, fingerprint: crypto.randomUUID(), amount: 120, description: invoice.number!,
        counterpartyName: customer.name, bookingDate: new Date(), valueDate: new Date(), importedById: user.id,
      } })));
      assert.equal(await autoReconcile([rows[0].fingerprint], user.id), 0);
      assert.equal(await prisma.payment.count({ where: { invoiceId: invoice.id } }), 0);
      assert.equal((await reminderBankCheck())?.(invoice), false);
      process.env.OPEN_BANKING_CREDENTIALS = "test";
      try {
        assert.equal(await reminderBankCheck(new Date("2026-10-13")), null);
        await prisma.bankReconciliationRun.update({ where: { id: "singleton" }, data: { error: "Test" } });
        assert.equal(await reminderBankCheck(new Date("2026-10-12")), null);
      } finally { delete process.env.OPEN_BANKING_CREDENTIALS; }
    });
    await t.test("Änderung einer gebuchten Bank-ID verlangt Prüfung, keine stille Umbuchung", async () => {
      const { bankEntry, saveStatement } = await import("../../lib/open-banking");
      const { confirmBankReview } = await import("../../lib/bank-review");
      const { autoReconcile, reconcileBankTransaction } = await import("../../lib/bank-reconciliation");
      const invoice = await newInvoice();
      const entry = bankEntry({ id: crypto.randomUUID(), currency: "EUR", amount: "120.00", creditDebitIndicator: "CRDT",
        status: "BOOK", bookingDate: "2026-10-01", valueDate: null, remittanceInformation: invoice.number, referenceNumber: null,
        debtorName: customer.name, debtorIban: null, note: null }, "correction")!;
      const row = { ...entry, accountIban: null };
      await saveStatement([row], 1, user.id);
      assert.equal(await autoReconcile([entry.fingerprint], user.id), 1);
      const update = { ...row, amount: "100.00" };
      assert.equal((await saveStatement([update], 1, user.id)).corrected, 1);
      assert.equal((await saveStatement([update], 1, user.id)).corrected, 0);
      const bank = await prisma.bankTransaction.findUniqueOrThrow({ where: { fingerprint: row.fingerprint }, include: { payment: true } });
      assert.equal(Number(bank.amount), 100);
      assert.equal(Number(bank.payment?.amount), 120);
      await assert.rejects(confirmBankReview(bank.id, bank.revision, user.id), /Zahlung/);
      await deletePayment(bank.payment!.id);
      await assert.rejects(confirmBankReview(bank.id, 0, user.id), /neu laden/);
      await confirmBankReview(bank.id, bank.revision, user.id);
      await reconcileBankTransaction(bank.id, invoice.id, user.id);
      assert.equal(Number((await prisma.invoice.findUniqueOrThrow({ where: { id: invoice.id } })).paidTotal), 100);
    });
    await t.test("Rückbuchung mit Referenz bleibt bis zur Bestätigung sichtbar", async () => {
      const { importElbaCsv, getReconciliationData } = await import("../../lib/bank-reconciliation");
      const { confirmBankReview } = await import("../../lib/bank-review");
      const invoice = await newInvoice();
      await settleFully(invoice.id, user.id);
      const csv = `02.10.2026;Rücklastschrift ${invoice.number};02.10.2026;-120,00;EUR;${tag}`;
      await importElbaCsv(csv, "bank.csv", user.id);
      const review = (await getReconciliationData()).reviews.find((r) => r.invoices.some((i) => i.id === invoice.id))!;
      assert.match(review.reviewReason!, /Rückbuchung/);
      await confirmBankReview(review.id, review.revision, user.id);
      await importElbaCsv(csv, "bank.csv", user.id);
      assert.ok(!(await getReconciliationData()).reviews.some((r) => r.id === review.id));
    });
    await t.test("Rücklastschrift ohne Referenz im selben Auszug verhindert automatische Zahlung", async () => {
      const { importElbaCsv, getReconciliationData } = await import("../../lib/bank-reconciliation");
      const invoice = await newInvoice();
      const csv = [
        `02.10.2026;Auftraggeber: ${customer.name} Zahlungsreferenz: ${invoice.number};02.10.2026;120,00;EUR;${tag}-in`,
        `03.10.2026;Rücklastschrift;03.10.2026;-120,00;EUR;${tag}-out`,
      ].join("\n");
      const result = await importElbaCsv(csv, "bank.csv", user.id, "account-" + tag);
      assert.equal(result.automaticMatches, 0);
      assert.ok((await getReconciliationData()).reviews.some((r) => r.invoices.some((i) => i.id === invoice.id)));
      assert.equal(await prisma.payment.count({ where: { invoiceId: invoice.id } }), 0);
    });
    await t.test("Regelentfernung respektiert verbleibende Regeln und öffnet nur manuell", async () => {
      const { removeBankRule } = await import("../../lib/bank-exclusions");
      const { importElbaCsv } = await import("../../lib/bank-reconciliation");
      const value = "regel-" + tag;
      const rules = await Promise.all(["TEXT", "NAME"].map((field) => prisma.bankExclusionRule.create({ data: { field, value } })));
      await importElbaCsv(`02.10.2026;Auftraggeber: ${value};02.10.2026;50,00;EUR;${value}`, "bank.csv", user.id);
      assert.equal(await removeBankRule(rules[0].id), 0);
      assert.equal(await removeBankRule(rules[1].id), 1);
      const bank = await prisma.bankTransaction.findFirstOrThrow({ where: { sourceReference: value } });
      assert.equal(bank.ignoredAt, null);
      assert.equal(bank.manualOnly, true);
    });
    await t.test("mehrfaches Bezahlt-Markieren erzeugt nur eine Zahlung", async () => {
      const invoice = await newInvoice();
      await Promise.all(Array.from({ length: 5 }, () => settleFully(invoice.id, user.id)));
      assert.equal(await prisma.payment.count({ where: { invoiceId: invoice.id } }), 1);
      assert.equal(Number((await prisma.invoice.findUniqueOrThrow({ where: { id: invoice.id } })).paidTotal), 120);
    });
    await t.test("Kundenübergabe nach Storno erneut verrechnen, Herkunft bewahren", async () => {
      await bookMovement({ ...movementInput, type: "IN", quantity: 10 });
      const { movement } = await bookMovement({ ...movementInput, type: "OUT", quantity: 1, customerId: customer.id });
      const input = { ...base, lines: [{ ...base.lines[0], supplyKind: "GOODS" as const, itemId: item.id, warehouseId: warehouse.id, sourceMovementId: movement.id }] };
      const first = await createDraftInvoice(input); await finalizeInvoice(first.id, user.id); await createStornoInvoice(first.id, user.id);
      const second = await createDraftInvoice(input); await finalizeInvoice(second.id, user.id);
      const originalLine = await prisma.invoiceLine.findFirstOrThrow({ where: { invoiceId: first.id } });
      assert.equal(originalLine.sourceMovementId, null); assert.equal(originalLine.historicalSourceMovementId, movement.id);
      assert.equal((await prisma.stock.findFirstOrThrow({ where: { itemId: item.id } })).quantity, 9);
    });
    await t.test("Lieferschein nach Storno erneut verrechnen", async () => {
      const note = await createDeliveryNote({ customerId: customer.id, lines: [{ itemId: item.id, warehouseId: warehouse.id, quantity: 1 }], deliveryMethod: "STOCK" }, user.id);
      const input = { ...base, lines: [{ ...base.lines[0], supplyKind: "GOODS" as const, itemId: item.id, warehouseId: warehouse.id, sourceDeliveryNoteLineId: note.lines[0].id }] };
      const first = await createDraftInvoice(input); await finalizeInvoice(first.id, user.id); await createStornoInvoice(first.id, user.id);
      const second = await createDraftInvoice(input); await finalizeInvoice(second.id, user.id);
      assert.equal((await prisma.invoiceLine.findFirstOrThrow({ where: { invoiceId: first.id } })).historicalSourceDeliveryNoteLineId, note.lines[0].id);
    });
    await t.test("paralleles Teilstorno verhindert die Reservierung der veralteten Menge", async () => {
      const note = await createDeliveryNote({
        customerId: customer.id, deliveryMethod: "DISTRIBUTOR_DIRECT", distributor: "Testdistributor",
        lines: [{ itemId: item.id, quantity: 5 }],
      }, user.id);
      const lineId = note.lines[0].id;
      const line = { ...base.lines[0], supplyKind: "GOODS" as const, itemId: item.id, sourceDeliveryNoteLineId: lineId };
      let attempt: Promise<unknown> | undefined;
      await prisma.$transaction(async (tx) => {
        // Halte das Update des Teilstornos offen, bis der Entwurf mit der zuvor gelesenen Menge darauf wartet.
        await tx.deliveryNoteLine.update({ where: { id: lineId }, data: { canceledQuantity: 2 } });
        const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
        attempt = createDraftInvoice({ ...base, lines: [{ ...line, quantity: 5 }] }).then(() => null, (error: unknown) => error);
        const deadline = Date.now() + 3000;
        while (Date.now() < deadline) {
          const [{ blocked }] = await tx.$queryRaw<{ blocked: boolean }[]>`
            SELECT EXISTS (
              SELECT 1 FROM pg_stat_activity
              WHERE ${pid}::integer = ANY (pg_blocking_pids(pid))
            ) AS blocked
          `;
          if (blocked) return;
          await delay(15);
        }
        assert.fail("Rechnungsentwurf wartete nicht auf das Teilstorno");
      });
      const result = await attempt;
      assert.equal((result as { status?: number } | null)?.status, 409);
      const draft = await createDraftInvoice({ ...base, lines: [{ ...line, quantity: 3 }] });
      assert.equal(Number(draft.lines[0].quantity), 3);
    });
    await t.test("Jahreszähler bleiben bei rückdatierten Rechnungen unabhängig", async () => {
      const issue = async (date: string) => {
        const issueDate = new Date(date + "T12:00:00Z");
        const draft = await createDraftInvoice({ ...base, issueDate, dueDate: issueDate });
        return (await finalizeInvoice(draft.id, user.id)).number!;
      };
      const prior = await issue("2025-12-30");
      const current = await issue("2026-01-02");
      const backdated = await issue("2025-12-31");
      const next = await issue("2026-01-03");
      const seq = (number: string) => Number(number.split("-").at(-1));
      assert.match(backdated, /2025-\d+$/);
      assert.match(next, /2026-\d+$/);
      assert.equal(seq(backdated), seq(prior) + 1);
      assert.equal(seq(next), seq(current) + 1);
    });
    await t.test("Rechnung und Storno frieren ihren Aussteller ein und spiegeln die Steuer", async () => {
      const settings = await prisma.companySettings.findUniqueOrThrow({ where: { id: "singleton" } });
      try {
        await prisma.companySettings.update({ where: { id: settings.id }, data: { name: "Alt GmbH", iban: "AT111" } });
        const draft = await createDraftInvoice({ ...base, lines: [{ ...base.lines[0], unitPrice: 0.05, taxRate: 10 }] });
        const invoice = await finalizeInvoice(draft.id, user.id);
        await prisma.companySettings.update({ where: { id: settings.id }, data: { name: "Neu GmbH", iban: "AT222" } });
        const reversal = await createStornoInvoice(invoice.id, user.id);
        const original = await prisma.invoice.findUniqueOrThrow({ where: { id: invoice.id } });
        assert.equal((original.issuerSnapshot as { iban: string }).iban, "AT111");
        assert.equal((reversal.issuerSnapshot as { iban: string }).iban, "AT222");
        assert.deepEqual(invoice.taxBreakdown, [{ rate: 10, net: 0.05, tax: 0.01 }]);
        assert.deepEqual(reversal.taxBreakdown, [{ rate: 10, net: -0.05, tax: -0.01 }]);
      } finally {
        await prisma.companySettings.update({ where: { id: settings.id }, data: { name: settings.name, iban: settings.iban } });
      }
    });
    await t.test("parallele Export-Worker holen jeden verpassten Monat einmal nach", async () => {
      process.env.SMTP_JSON = "1";
      const recipientEmail = `export-${tag}@example.invalid`;
      for (const month of ["01", "02", "03"]) {
        const issueDate = new Date(`2026-${month}-01T00:00:00Z`);
        const draft = await createDraftInvoice({ ...base, issueDate, dueDate: issueDate });
        await finalizeInvoice(draft.id, user.id);
      }
      const schedule = await prisma.exportSchedule.create({
        data: { name: "Nachholtest", recipientEmail, nextRun: new Date("2026-02-01"), emailSubject: "Test {zeitraum}" },
      });
      const now = new Date("2026-04-01T01:00:00Z");
      await Promise.all([runDueExportSchedules(now), runDueExportSchedules(now), runDueExportSchedules(now)]);
      const events = await prisma.mailEvent.findMany({ where: { recipient: recipientEmail }, orderBy: { createdAt: "asc" } });
      assert.deepEqual(events.map(({ subject }) => subject), ["Test Jänner 2026", "Test Februar 2026", "Test März 2026"]);
      assert.ok(events.every(({ status, exportRunId }) => status === "SIMULATED" && exportRunId));
      const updated = await prisma.exportSchedule.findUniqueOrThrow({ where: { id: schedule.id } });
      assert.equal(updated.nextRun.toISOString(), "2026-05-01T00:00:00.000Z");
      assert.equal(updated.exportRunId, null);
    });
    await t.test("ein bereits vom Mailserver angenommener Export wird nach einem Abbruch abgeglichen", async () => {
      const recipientEmail = `recover-${tag}@example.invalid`;
      const nextRun = new Date("2026-02-01");
      const exportRunId = crypto.randomUUID();
      const schedule = await prisma.exportSchedule.create({ data: {
        name: "Abgleich", nextRun, recipientEmail, exportRunId, exportRunPhase: "SENDING",
        exportRunStartedAt: nextRun, exportRunReference: nextRun, exportRunScheduled: true,
      } });
      await prisma.mailEvent.create({ data: { kind: "EXPORT", recipient: recipientEmail, subject: "Test", status: "ACCEPTED", exportRunId } });
      await runDueExportSchedules(new Date("2026-02-03"));
      const updated = await prisma.exportSchedule.findUniqueOrThrow({ where: { id: schedule.id } });
      assert.equal(updated.nextRun.toISOString(), "2026-03-01T00:00:00.000Z");
      assert.ok(updated.lastRunAt);
      assert.equal(await prisma.mailEvent.count({ where: { recipient: recipientEmail } }), 1);
    });
    await t.test("ein unterbrochener Export mit unklarem Versand bleibt zur Prüfung stehen", async () => {
      const recipientEmail = `review-${tag}@example.invalid`;
      const nextRun = new Date("2026-02-01");
      const exportRunId = crypto.randomUUID();
      const schedule = await prisma.exportSchedule.create({ data: {
        name: "Versand unklar", nextRun, recipientEmail, exportRunId, exportRunPhase: "SENDING",
        exportRunStartedAt: nextRun, exportRunReference: nextRun, exportRunScheduled: true,
      } });
      await prisma.mailEvent.create({ data: { kind: "EXPORT", recipient: recipientEmail, subject: "Test", status: "PENDING", exportRunId } });
      await runDueExportSchedules(new Date("2026-02-03"));
      const updated = await prisma.exportSchedule.findUniqueOrThrow({ where: { id: schedule.id } });
      assert.equal(updated.exportRunPhase, "REVIEW");
      assert.equal(updated.nextRun.toISOString(), nextRun.toISOString());
      assert.equal(await prisma.mailEvent.count({ where: { recipient: recipientEmail } }), 1);
    });
    await t.test("Mehrere fällige Perioden bleiben auch bei wiederholtem Scheduler-Start gesperrt", async () => {
      const stale = businessDay();
      stale.setUTCFullYear(stale.getUTCFullYear() - 1);
      const create = (nextRun: Date, autoSend: boolean) => prisma.recurringInvoice.create({ data: {
        name: "Terminprüfung", customerId: customer.id, nextRun, autoSend, interval: "MONTHLY",
        lines: { create: { position: 1, description: "Abo", quantity: 1, unitPrice: 10 } },
      } });
      const blocked = await create(stale, true);
      const due = await create(new Date(Date.now() - 86400000), false);
      await assert.rejects(generateInvoiceFromTemplate(blocked.id, user.id, stale), /Mehrere Termine/);
      await runDueRecurringInvoices();
      await runDueRecurringInvoices();
      assert.equal(await prisma.invoice.count({ where: { recurringInvoiceId: blocked.id } }), 0);
      assert.deepEqual((await prisma.recurringInvoice.findUniqueOrThrow({ where: { id: blocked.id } })).nextRun, stale);
      assert.equal(await prisma.invoice.count({ where: { recurringInvoiceId: due.id } }), 1);
    });
    await t.test("Vorlage pro Termin nur einmal, aktuelle Preise bei Folgeperiode", async () => {
      const software = await prisma.softwareItem.create({ data: { name: "Abo", unitPrice: 100 } });
      const template = await prisma.recurringInvoice.create({ data: { name: "Test Abo", customerId: customer.id, nextRun: businessDay(), autoSend: false, lines: { create: { position: 1, softwareItemId: software.id, quantity: 1, unit: "Monat" } } } });
      const results = await Promise.allSettled(Array.from({ length: 3 }, () => generateInvoiceFromTemplate(template.id, user.id, template.nextRun)));
      assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
      assert.equal(await prisma.invoice.count({ where: { recurringInvoiceId: template.id } }), 1);
      const updated = await prisma.recurringInvoice.findUniqueOrThrow({ where: { id: template.id } });
      assert.deepEqual(updated.nextRun, addInterval(template.nextRun, template.interval));
      await prisma.softwareItem.update({ where: { id: software.id }, data: { unitPrice: 150 } });
      const next = await generateInvoiceFromTemplate(template.id, user.id);
      assert.equal(Number(next.invoice.netTotal), 150);
    });
    await t.test("fehlgeschlagene Finalisierung hinterlässt weder Entwurf noch Terminfortschritt", async () => {
      const template = await prisma.recurringInvoice.create({ data: { name: "Ungültig", customerId: customer.id, taxTreatment: "REVERSE_CHARGE", nextRun: new Date("2026-09-01"), autoSend: false, lines: { create: { position: 1, description: "Wartung", quantity: 1, unitPrice: 100 } } } });
      for (let i = 0; i < 2; i++) await assert.rejects(generateInvoiceFromTemplate(template.id, user.id));
      assert.equal(await prisma.invoice.count({ where: { recurringInvoiceId: template.id } }), 0);
      assert.equal((await prisma.recurringInvoice.findUniqueOrThrow({ where: { id: template.id } })).nextRun.toISOString(), template.nextRun.toISOString());
    });
    await t.test("automatischer Versand wird auch bei parallelem Aufruf nur einmal ausgeführt", async () => {
      await prisma.customer.update({ where: { id: customer.id }, data: { email: `${tag}@example.invalid` } });
      process.env.SMTP_JSON = "1";
      const template = await prisma.recurringInvoice.create({ data: { name: "Versandtest", customerId: customer.id, nextRun: new Date("2026-08-01"), autoSend: true, lines: { create: { position: 1, description: "Abo", quantity: 1, unitPrice: 50 } } } });
      const generated = await generateInvoiceFromTemplate(template.id, user.id);
      assert.equal(generated.emailSent, true, generated.emailError ?? "");
      const invoice = await prisma.invoice.findUniqueOrThrow({ where: { id: generated.invoice.id } });
      assert.equal(invoice.recurringDeliveryState, "SENT");
      assert.equal(invoice.status, "SENT");
      assert.equal(invoice.recurringDeliveryAttempts, 1);
      assert.ok(invoice.sentAt);
      assert.equal(await prisma.mailEvent.count({ where: { invoiceId: invoice.id, status: "SIMULATED" } }), 1);
      await Promise.all([retryPendingRecurringDeliveries(), retryPendingRecurringDeliveries()]);
      assert.equal(await prisma.mailEvent.count({ where: { invoiceId: invoice.id } }), 1);
      const repeats = await Promise.allSettled([sendInvoiceEmail(invoice.id), sendInvoiceEmail(invoice.id)]);
      assert.equal(repeats.filter((result) => result.status === "fulfilled").length, 1);
      assert.equal(await prisma.mailEvent.count({ where: { invoiceId: invoice.id } }), 2);
      delete process.env.SMTP_JSON;
      process.env.SMTP_HOST = "";
      await assert.rejects(sendInvoiceEmail(invoice.id), /SMTP ist nicht konfiguriert/);
      assert.equal((await prisma.invoice.findUniqueOrThrow({ where: { id: invoice.id } })).recurringDeliveryState, "FAILED");
      process.env.SMTP_JSON = "1";
    });
    await t.test("fehlgeschlagener Versand bleibt erhalten und wird nach Konfiguration nachgeholt", async () => {
      delete process.env.SMTP_JSON;
      process.env.SMTP_HOST = "";
      const template = await prisma.recurringInvoice.create({ data: { name: "Retrytest", customerId: customer.id, nextRun: new Date("2026-08-01"), autoSend: true, lines: { create: { position: 1, description: "Abo", quantity: 1, unitPrice: 50 } } } });
      const generated = await generateInvoiceFromTemplate(template.id, user.id);
      assert.equal(generated.emailSent, false);
      assert.ok(generated.emailError);
      let invoice = await prisma.invoice.findUniqueOrThrow({ where: { id: generated.invoice.id } });
      assert.equal(invoice.recurringDeliveryState, "FAILED");
      assert.equal(invoice.status, "OPEN");
      assert.equal(await prisma.mailEvent.count({ where: { invoiceId: invoice.id, status: "FAILED" } }), 1);
      process.env.SMTP_JSON = "1";
      await prisma.invoice.update({ where: { id: invoice.id }, data: { recurringDeliveryRetryAt: new Date("2020-01-01") } });
      const retry = await retryPendingRecurringDeliveries();
      assert.equal(retry.sent, 1);
      invoice = await prisma.invoice.findUniqueOrThrow({ where: { id: invoice.id } });
      assert.equal(invoice.recurringDeliveryState, "SENT");
      assert.equal(invoice.recurringDeliveryAttempts, 2);
      assert.equal(await prisma.invoice.count({ where: { recurringInvoiceId: template.id } }), 1);
      assert.equal(await prisma.mailEvent.count({ where: { invoiceId: invoice.id, status: "SIMULATED" } }), 1);
    });
    await t.test("unklar unterbrochener Versand wird nicht automatisch doppelt gesendet", async () => {
      const invoice = await newInvoice();
      await prisma.invoice.update({ where: { id: invoice.id }, data: { recurringDeliveryState: "SENDING", recurringDeliveryStartedAt: new Date("2020-01-01") } });
      const before = await prisma.mailEvent.count({ where: { invoiceId: invoice.id } });
      const retry = await retryPendingRecurringDeliveries();
      assert.equal(retry.review, 1);
      assert.equal((await prisma.invoice.findUniqueOrThrow({ where: { id: invoice.id } })).recurringDeliveryState, "REVIEW");
      assert.equal(await prisma.mailEvent.count({ where: { invoiceId: invoice.id } }), before);
    });
    await t.test("nach SMTP-Annahme unterbrochene Zustandsaktualisierung wird abgeglichen", async () => {
      const invoice = await newInvoice();
      await prisma.invoice.update({ where: { id: invoice.id }, data: { recurringDeliveryState: "SENDING", recurringDeliveryStartedAt: new Date("2020-01-01") } });
      await prisma.mailEvent.create({ data: { kind: "INVOICE", invoiceId: invoice.id, recipient: `${tag}@example.invalid`, subject: "Test", status: "ACCEPTED" } });
      const retry = await retryPendingRecurringDeliveries();
      assert.equal(retry.review, 0);
      assert.equal((await prisma.invoice.findUniqueOrThrow({ where: { id: invoice.id } })).recurringDeliveryState, "SENT");
      assert.equal(await prisma.mailEvent.count({ where: { invoiceId: invoice.id } }), 1);
    });
    await t.test("Rechnung und Auto-Versand laufen vom 31. Juli über den Februar jeden Monat", async () => {
      process.env.SMTP_JSON = "1";
      await prisma.customer.update({ where: { id: customer.id }, data: { email: `${tag}@example.invalid` } });
      const template = await prisma.recurringInvoice.create({ data: {
        name: "Monatsende", customerId: customer.id, nextRun: new Date("2026-07-31T00:00:00.000Z"), autoSend: true,
        lines: { create: { position: 1, description: "Monatsabo", quantity: 1, unitPrice: 10 } },
      } });
      const periods: string[] = [];
      for (let month = 0; month < 9; month++) {
        const result = await generateInvoiceFromTemplate(template.id, user.id);
        assert.equal(result.emailSent, true, result.emailError ?? "");
        const invoice = await prisma.invoice.findUniqueOrThrow({ where: { id: result.invoice.id } });
        assert.equal(invoice.recurringDeliveryState, "SENT");
        periods.push(invoice.recurringPeriod!.toISOString().slice(0, 10));
      }
      assert.deepEqual(periods, ["2026-07-31", "2026-08-31", "2026-09-30", "2026-10-31", "2026-11-30", "2026-12-31", "2027-01-31", "2027-02-28", "2027-03-31"]);
      const invoices = await prisma.invoice.findMany({ where: { recurringInvoiceId: template.id }, select: { id: true } });
      assert.equal(invoices.length, 9);
      assert.equal(await prisma.mailEvent.count({ where: { invoiceId: { in: invoices.map(({ id }) => id) }, status: "SIMULATED" } }), 9);
    });
    await t.test("Skonto bleibt bei Teilzahlungen erhalten und gilt bis zum letzten Kalendertag", async () => {
      for (const [price, first, rest, discount] of [[100, 40, 58, 2], [106.75, 104.61, 0, 2.14]]) {
        const draft = await createDraftInvoice({ ...base, lines: [{ ...base.lines[0], unitPrice: price, taxRate: 0 }] });
        await prisma.invoice.update({ where: { id: draft.id }, data: { skontoPercent: 2, skontoDays: 7 } });
        const invoice = await finalizeInvoice(draft.id, user.id);
        const input = { amount: first, grantSkonto: true, method: "BANK_TRANSFER" as const };
        await assert.rejects(recordPayment(invoice.id, { ...input, date: new Date("2026-09-09") }, user.id), /Skontofrist/);
        const date = new Date("2026-09-08T21:59Z");
        let paid = await recordPayment(invoice.id, { ...input, date }, user.id);
        if (rest) paid = await recordPayment(invoice.id, { ...input, date, grantSkonto: false, amount: rest }, user.id);
        assert.equal(Number(paid.skontoGranted), discount);
        assert.equal(paid.status, "PAID");
      }
    });
    await t.test("Nullrechnung wird ohne Zahlung abgeschlossen und nie gemahnt", async () => {
      const { sendReminderEmail } = await import("../../lib/reminders");
      const draft = await createDraftInvoice({ ...base, lines: [{ ...base.lines[0], unitPrice: 0 }] });
      const invoice = await finalizeInvoice(draft.id, user.id);
      assert.equal(invoice.status, "PAID");
      assert.equal((await settleFully(invoice.id, user.id)).status, "PAID");
      assert.equal(await prisma.payment.count({ where: { invoiceId: invoice.id } }), 0);
      await assert.rejects(sendReminderEmail(invoice.id), /bezahlt/);
    });
    await t.test("Lieferschein kann auch nach Teilstorno nur über seine Restmenge abgerechnet werden", async () => {
      const { cancelDeliveryNote } = await import("../../lib/delivery-notes");
      await bookMovement({ ...movementInput, type: "IN", quantity: 3 });
      const line = { ...base.lines[0], itemId: item.id, warehouseId: warehouse.id, quantity: 3 };
      const note = await createDeliveryNote({ customerId: customer.id, deliveryMethod: "STOCK", lines: [line] }, user.id);
      const source = note.lines[0];
      const direct = { ...base, lines: [{ ...line, sourceMovementId: source.movementId }] };
      await assert.rejects(createDraftInvoice(direct), /Lieferschein/);
      await cancelDeliveryNote(note.id, user.id, "Rückgabe", [{ lineId: source.id, quantity: 1 }]);
      await assert.rejects(createDraftInvoice(direct), /Lieferschein/);
      const linked = { ...line, sourceDeliveryNoteLineId: source.id };
      await assert.rejects(createDraftInvoice({ ...base, lines: [linked] }), /Menge/);
      const draft = await createDraftInvoice({ ...base, lines: [{ ...linked, quantity: 2 }] });
      await finalizeInvoice(draft.id, user.id);
      await assert.rejects(createDraftInvoice(direct), /Lieferschein/);
    });
    await t.test("Gegenläufige Artikelreihenfolge bei Rechnung und Storno erhält beide Bestände", async () => {
      const lines: (typeof base.lines[number] & { itemId: string; warehouseId: string })[] = [];
      for (const name of ["A", "B"]) {
        const article = await prisma.item.create({ data: { name: name + tag } });
        await bookMovement({ ...movementInput, type: "IN", itemId: article.id, quantity: 2 });
        lines.push({ ...base.lines[0], itemId: article.id, warehouseId: warehouse.id });
      }
      const drafts = await Promise.all([lines, [...lines].reverse()].map((positions) => createDraftInvoice({ ...base, lines: positions })));
      const invoices = await Promise.all(drafts.map((draft) => finalizeInvoice(draft.id, user.id)));
      const quantities = async () => (await prisma.stock.findMany({
        where: { warehouseId: warehouse.id, itemId: { in: lines.map((line) => line.itemId) } },
      })).map((row) => row.quantity);
      assert.deepEqual(await quantities(), [0, 0]);
      await Promise.all(invoices.map((invoice) => createStornoInvoice(invoice.id, user.id)));
      assert.deepEqual(await quantities(), [2, 2]);
    });
    await t.test("Warenabo übernimmt Periodenbeginn, deaktivierte Vorlage stoppt den Scheduler", async () => {
      const template = await prisma.recurringInvoice.create({ data: {
        name: "Waren", customerId: customer.id, nextRun: new Date("2026-09-01"), active: false, autoSend: false,
        lines: { create: { position: 1, description: "Ware", supplyKind: "GOODS", quantity: 1, unitPrice: 10 } },
      } });
      await assert.rejects(generateInvoiceFromTemplate(template.id, user.id, template.nextRun), /deaktiviert/);
      await prisma.recurringInvoice.update({ where: { id: template.id }, data: { active: true } });
      const { invoice } = await generateInvoiceFromTemplate(template.id, user.id, template.nextRun);
      assert.deepEqual(invoice.deliveryDate, template.nextRun);
    });
    await t.test("Parallelversand, unklarer Versand und noch nicht fällige Mahnungen", async () => {
      process.env.SMTP_JSON = "1";
      const { sendReminderEmail, reviewReminder, runAutoReminders } = await import("../../lib/reminders");
      const { businessDay, addDays } = await import("../../lib/dates");
      const recipient = tag + "@example.invalid";
      const client = await prisma.customer.create({ data: { name: tag, email: recipient } });
      const make = async (days: number) => {
        const dueDate = addDays(businessDay(), -days);
        const draft = await createDraftInvoice({ ...base, issueDate: dueDate, dueDate, customerId: client.id });
        return finalizeInvoice(draft.id, user.id);
      };
      await assert.rejects(sendReminderEmail((await make(0)).id), /überfällige/);
      const invoice = await make(7);
      const settings = await prisma.companySettings.findUniqueOrThrow({ where: { id: "singleton" } });
      await prisma.companySettings.update({ where: { id: settings.id }, data: { autoReminders: true, reminderDays: 7 } });
      try {
        const attempts = await Promise.allSettled(Array.from({ length: 4 }, () => sendReminderEmail(invoice.id, 0)));
        assert.equal(attempts.filter((a) => a.status === "fulfilled").length, 1);
        assert.equal(await prisma.mailEvent.count({ where: { invoiceId: invoice.id, status: "SIMULATED" } }), 1);
        assert.equal((await prisma.invoice.findUniqueOrThrow({ where: { id: invoice.id } })).reminderCount, 1);
        await assert.rejects(sendReminderEmail(invoice.id), /Heute/);
        const blocked = await make(10);
        const event = await prisma.mailEvent.create({ data: { invoiceId: blocked.id, kind: "REMINDER", recipient, subject: "Test", reminderStage: 1 } });
        await assert.rejects(sendReminderEmail(blocked.id, 0), /ungeklärt/);
        await assert.rejects(reviewReminder(blocked.id, event.id, false, user.id), /läuft/);
        await prisma.mailEvent.update({ where: { id: event.id }, data: { createdAt: addDays(businessDay(), -1) } });
        await reviewReminder(blocked.id, event.id, false, user.id);
        await assert.rejects(reviewReminder(blocked.id, event.id, true, user.id), /geprüft/);
        assert.equal((await sendReminderEmail(blocked.id, 0)).reminderCount, 1);
        const confirmed = await make(10);
        const failed = await prisma.mailEvent.create({ data: {
          invoiceId: confirmed.id, kind: "REMINDER", status: "FAILED", recipient, subject: "Test", reminderStage: 1,
        } });
        await reviewReminder(confirmed.id, failed.id, true, user.id);
        assert.equal((await prisma.invoice.findUniqueOrThrow({ where: { id: confirmed.id } })).reminderCount, 1);
        await assert.rejects(sendReminderEmail(confirmed.id), /Heute/);
        const due = await make(7);
        const early = await make(6);
        await runAutoReminders();
        assert.equal((await prisma.invoice.findUniqueOrThrow({ where: { id: due.id } })).reminderCount, 1);
        assert.equal((await prisma.invoice.findUniqueOrThrow({ where: { id: early.id } })).reminderCount, 0);
      } finally {
        await prisma.companySettings.update({ where: { id: settings.id }, data: { autoReminders: settings.autoReminders, reminderDays: settings.reminderDays } });
      }
    });
  } finally { await prisma.$disconnect(); }
});
