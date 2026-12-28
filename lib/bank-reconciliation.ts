import { filterOverlaps } from "@/lib/bank-history";
import { bankReviews, detectReturns } from "@/lib/bank-review";
import { applyBankExclusions, cleanIban, insertBankRows } from "@/lib/bank-exclusions";
import { createHash } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { ApiError } from "@/lib/api-helpers";
import { businessDay } from "@/lib/dates";
import { openAmount, recordPayment, skontoAmount, skontoDeadline } from "@/lib/payments";

const MAX_CSV_ROWS = 10_000;
const cents = (value: number) => Math.round(value * 100);

export type ParsedBankTransaction = {
  bookingDate: Date;
  valueDate: Date;
  amount: number;
  currency: string;
  description: string;
  counterpartyName: string | null;
  counterpartyIban: string | null;
  paymentReference: string | null;
  sourceReference: string | null;
  sourceRow: number;
};

export type MatchCandidate = {
  customerId?: string;
  id: string;
  number: string | null;
  customerName: string;
  issueDate: Date;
  dueDate: Date;
  grossTotal: number;
  paidTotal: number;
  skontoGranted: number;
  skontoPercent: number;
  skontoDays: number;
};

export type MatchSuggestion = {
  invoiceId: string;
  invoiceNumber: string;
  customerName: string;
  openAmount: number;
  score: number;
  confidence: "AUTO" | "SUGGESTION";
  reasons: string[];
  grantSkonto: boolean;
};

function parseCsvRows(input: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;

  for (let i = 0; i < input.length; i += 1) {
    const char = input[i];
    if (quoted) {
      if (char === '"' && input[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"') quoted = true;
    else if (char === ";") {
      row.push(field);
      field = "";
    } else if (char === "\n") {
      row.push(field.replace(/\r$/, ""));
      if (row.some((value) => value.trim() !== "")) rows.push(row);
      if (rows.length > MAX_CSV_ROWS) throw new ApiError(400, `Die CSV darf höchstens ${MAX_CSV_ROWS} Zeilen enthalten`);
      row = [];
      field = "";
    } else {
      field += char;
    }
  }
  if (quoted) throw new ApiError(400, "Die CSV enthält ein nicht geschlossenes Anführungszeichen");
  row.push(field.replace(/\r$/, ""));
  if (row.some((value) => value.trim() !== "")) rows.push(row);
  return rows;
}

function parseElbaDate(value: string, row: number): Date {
  const match = value.trim().match(/^(\d{2})\.(\d{2})\.(\d{4})$/);
  if (!match) throw new ApiError(400, `Ungültiges Datum in CSV-Zeile ${row}`);
  const [, day, month, year] = match;
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day), 12));
  if (
    date.getUTCFullYear() !== Number(year) ||
    date.getUTCMonth() !== Number(month) - 1 ||
    date.getUTCDate() !== Number(day)
  ) {
    throw new ApiError(400, `Ungültiges Datum in CSV-Zeile ${row}`);
  }
  return date;
}

function extract(description: string, label: string, followingLabels: string[]) {
  const end = followingLabels.map((item) => item.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  const pattern = new RegExp(`${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}:\\s*(.*?)(?=\\s+(?:${end}):|$)`, "i");
  return description.match(pattern)?.[1]?.trim() || null;
}

function parseGermanAmount(value: string, row: number) {
  if (!/^[+-]?(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d{1,2})?$/.test(value.trim()) ||
      (value.includes(".") && !value.includes(","))) {
    throw new ApiError(400, 'Ungültiger Betrag in CSV-Zeile ' + row + ' (z. B. 1.234,56)');
  }
  const normalized = value.trim().replace(/\./g, "").replace(",", ".");
  const amount = Number(normalized);
  if (!Number.isFinite(amount) || Math.abs(amount) >= 1e10) throw new ApiError(400, `Ungültiger Betrag in CSV-Zeile ${row}`);
  return Math.round(amount * 100) / 100;
}

export function parseElbaCsv(input: string): ParsedBankTransaction[] {
  const clean = input.replace(/^\uFEFF/, "");
  return parseCsvRows(clean).map((columns, index) => {
    const sourceRow = index + 1;
    if (columns.length !== 6) {
      throw new ApiError(400, `CSV-Zeile ${sourceRow} hat ${columns.length} statt 6 Spalten`);
    }
    const [bookingDate, description, valueDate, rawAmount, rawCurrency, sourceReference] = columns;
    const amount = parseGermanAmount(rawAmount, sourceRow);
    if (!/^[A-Z]{3}$/i.test(rawCurrency.trim())) throw new ApiError(400, "Ungültige Währung in CSV-Zeile " + sourceRow);
    const party = amount < 0 ? "Empfänger" : "Auftraggeber";
    const counterpartyName = extract(description, party, [
      "Zahlungsreferenz", "Verwendungszweck", `IBAN ${party}`, `BIC ${party}`, "Auftraggeberreferenz",
    ]);
    const counterpartyIban = extract(description, `IBAN ${party}`, [`BIC ${party}`, "Auftraggeberreferenz"]);
    const paymentReference =
      extract(description, "Zahlungsreferenz", [`IBAN ${party}`, `BIC ${party}`, "Auftraggeberreferenz"]) ??
      extract(description, "Verwendungszweck", [`IBAN ${party}`, `BIC ${party}`, "Auftraggeberreferenz"]);

    return {
      bookingDate: parseElbaDate(bookingDate, sourceRow),
      valueDate: parseElbaDate(valueDate, sourceRow),
      amount,
      currency: rawCurrency.trim().toUpperCase(),
      description: description.trim(),
      counterpartyName,
      counterpartyIban,
      paymentReference,
      sourceReference: sourceReference.trim() || null,
      sourceRow,
    };
  });
}

function normalized(value: string) {
  return value.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export function payerName(value: string) {
  return value.normalize("NFC").toLocaleUpperCase("de-AT").trim().replace(/\s+/g, " ");
}

export function hasInvoiceReference(description: string, invoiceNumber: string) {
  const characters = normalized(invoiceNumber).split("");
  if (characters.length < 4) return normalized(description) === characters.join("");
  const flexibleNumber = characters.join("[^A-Z0-9]*");
  return new RegExp(`(?:^|[^A-Z0-9])${flexibleNumber}(?![A-Z0-9])`, "i").test(description);
}

function nameSimilarity(left: string | null, right: string) {
  if (!left) return 0;
  const tokens = (value: string) => new Set(
    value.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toUpperCase().split(/[^A-Z0-9]+/)
      .filter((token) => token.length >= 3 && !["GMBH", "AG", "KG", "EINZELUNTERNEHMEN"].includes(token)),
  );
  const a = tokens(left);
  const b = tokens(right);
  if (a.size === 0 || b.size === 0) return 0;
  const common = [...a].filter((token) => b.has(token)).length;
  return common / Math.max(a.size, b.size);
}

export function suggestMatches(
  transaction: Pick<ParsedBankTransaction, "amount" | "bookingDate" | "description" | "counterpartyName"> & {
    paymentReference?: string | null;
    payerCustomerId?: string | null;
  },
  invoices: MatchCandidate[],
): MatchSuggestion[] {
  if (transaction.amount <= 0) return [];
  const day = businessDay(transaction.bookingDate).toISOString().slice(0, 10);
  let references = 0;
  const suggestions = invoices.flatMap((invoice): MatchSuggestion[] => {
    if (!invoice.number) return [];
    const open = openAmount(invoice);
    if (open <= 0) return [];
    const exactReference = hasInvoiceReference(transaction.description, invoice.number);
    const shortNumber = invoice.number.replace(/([-/ ])0+(?=[1-9]\d*$)/, "$1");
    const shortened = !exactReference && shortNumber !== invoice.number && hasInvoiceReference(transaction.description, shortNumber);
    if (exactReference || shortened) references++;
    const knownPayer = !!transaction.payerCustomerId && transaction.payerCustomerId === invoice.customerId;
    const conflictingPayer = transaction.payerCustomerId !== undefined && !knownPayer;
    const exactAmount = cents(transaction.amount) === cents(open);
    const partialAmount = transaction.amount > 0 && cents(transaction.amount) < cents(open);
    const deadline = skontoDeadline(invoice);
    const discounted = openAmount({ ...invoice, skontoGranted: skontoAmount(invoice) });
    const afterIssue = day >= businessDay(invoice.issueDate).toISOString().slice(0, 10);
    const skontoMatch =
      invoice.skontoGranted === 0 &&
      deadline !== null &&
      afterIssue && day <= deadline.toISOString().slice(0, 10) &&
      cents(transaction.amount) === cents(discounted);
    const similarity = nameSimilarity(transaction.counterpartyName, invoice.customerName);
    const plausibleDate = transaction.bookingDate >= new Date(invoice.issueDate.getTime() - 3 * 86_400_000);
    const overpayment = cents(transaction.amount) > cents(open);
    let score = 0;
    const reasons: string[] = [];

    if (exactReference) {
      score += 65;
      reasons.push("Rechnungsnummer im Buchungstext");
    } else if (shortened) {
      score += 45;
      reasons.push("Rechnungsnummer ohne führende Nullen");
    }
    if (knownPayer) {
      score += 35;
      reasons.push("Auftraggeber-IBAN aus früheren Zahlungen dieses Kunden bekannt");
    } else if (conflictingPayer) {
      reasons.push("IBAN bisher einem anderen oder mehreren Kunden zugeordnet");
    }
    if (exactAmount) {
      score += 30;
      reasons.push("Betrag entspricht dem offenen Betrag");
    } else if (skontoMatch) {
      score += 27;
      reasons.push("Betrag entspricht dem fristgerechten Skontobetrag");
    } else if (partialAmount) {
      score += 12;
      reasons.push("Betrag ist als Teilzahlung möglich");
    }
    if (similarity >= 0.65) {
      score += 20;
      reasons.push("Auftraggeber passt zum Kunden");
    } else if (similarity >= 0.4) {
      score += 10;
      reasons.push("Auftraggeber ähnelt dem Kunden");
    }
    if (plausibleDate) score += 5;
    if (!afterIssue) reasons.push("Zahlung vor Rechnungsdatum");
    if (overpayment) {
      score -= 25;
      reasons.push("Betrag übersteigt den offenen Rest");
    }
    if (score < 35) return [];

    const numberIsDistinct = /[a-z]/i.test(invoice.number) || /^\d{4}(?:\d{4})?-\d{3,}$/.test(invoice.number) ||
      normalized(transaction.description) === normalized(invoice.number);
    const nameConflict = !transaction.counterpartyName?.trim() ||
      payerName(transaction.counterpartyName) !== payerName(invoice.customerName) || !normalized(invoice.customerName);
    // Nur eine vollständige Referenz, optional mit einem eindeutigen Feldnamen.
    const reference = (transaction.paymentReference || transaction.description).trim();
    const segments = (value: string) => value.toUpperCase().split(/[- /]+/).join(" ");
    const standalone = [reference, reference.replace(/^(?:Rechnung(?:snummer)?|Zahlungsreferenz|Verwendungszweck)\s*:?\s+/i, "")]
      .some((value) => segments(value) === segments(invoice.number!));
    if (exactReference && !standalone) reasons.push("Keine alleinstehende Rechnungsreferenz");
    if (nameConflict) reasons.push("Auftraggeber fehlt oder weicht vom Kundennamen ab");
    if (nameConflict || conflictingPayer || !standalone) score = Math.min(score, 80);
    const automatic = standalone && exactReference && numberIsDistinct && afterIssue && !conflictingPayer && !nameConflict &&
      !overpayment && (exactAmount || skontoMatch);
    return [{
      invoiceId: invoice.id,
      invoiceNumber: invoice.number,
      customerName: invoice.customerName,
      openAmount: open,
      score: Math.max(0, Math.min(100, score)),
      confidence: automatic ? "AUTO" : "SUGGESTION",
      reasons,
      grantSkonto: skontoMatch,
    }];
  });
  // Vor dem Kürzen der Vorschlagsliste auch weitere, schwächere Referenzen berücksichtigen.
  const multipleNumbers = transaction.description.match(/(?:^|[^0-9])\d{4}(?:\d{4})?[- /]\d{2,}/g);
  if (references > 1 || (multipleNumbers?.length ?? 0) > 1) {
    for (const item of suggestions) {
      item.confidence = "SUGGESTION";
      item.reasons.push("Mehrere Rechnungsnummern im Buchungstext");
    }
  }
  return suggestions.sort((a, b) => b.score - a.score).slice(0, 3);
}

function fingerprint(accountIban: string | null, transaction: ParsedBankTransaction) {
  return createHash("sha256").update([
    accountIban ?? "",
    transaction.bookingDate.toISOString(),
    transaction.valueDate.toISOString(),
    transaction.amount.toFixed(2),
    transaction.currency,
    transaction.description,
    transaction.sourceReference ?? "",
  ].join("\u001f")).digest("hex");
}

function invoiceCandidates() {
  return prisma.invoice.findMany({
    where: { type: "INVOICE", number: { not: null }, status: { in: ["OPEN", "SENT"] } },
    select: {
      id: true, number: true, customerId: true, customerName: true, issueDate: true, dueDate: true,
      grossTotal: true, paidTotal: true, skontoGranted: true, skontoPercent: true, skontoDays: true,
    },
  });
}

function toCandidate(invoice: Awaited<ReturnType<typeof invoiceCandidates>>[number]): MatchCandidate {
  return {
    ...invoice,
    grossTotal: Number(invoice.grossTotal),
    paidTotal: Number(invoice.paidTotal),
    skontoGranted: Number(invoice.skontoGranted),
  };
}

async function payerHistory() {
  const payments = await prisma.payment.findMany({
    where: { automatic: false, bankTransaction: { reviewReason: null, revision: 0 }, invoice: { status: { in: ["OPEN", "SENT", "PAID"] } } },
    select: { bankTransaction: { select: { counterpartyIban: true } }, invoice: { select: { customerId: true } } },
  });
  const owners = new Map<string, string | null>();
  for (const payment of payments) {
    const iban = normalized(payment.bankTransaction?.counterpartyIban ?? "");
    if (!iban) continue;
    const customer = payment.invoice.customerId;
    owners.set(iban, owners.has(iban) && owners.get(iban) !== customer ? null : customer);
  }
  return owners;
}

export async function autoReconcile(fingerprints: string[], userId: string | null, connected: (string | null)[] = []) {
  await applyBankExclusions(undefined, connected);
  await detectReturns(hasInvoiceReference);
  if (!fingerprints.length) return 0;
  const scope = new Set(fingerprints);
  const pending = await prisma.bankTransaction.findMany({
    where: { currency: "EUR", amount: { gt: 0 }, payment: null, ignoredAt: null },
    orderBy: { bookingDate: "asc" },
  });
  if (!pending.length) return 0;
  const owners = await payerHistory();
  const candidates = (await invoiceCandidates()).map(toCandidate);
  const closed = (await prisma.invoice.findMany({
    where: { number: { not: null }, status: { in: ["PAID", "CANCELED"] } },
    select: { number: true },
  })).map(({ number }) => ({ number: number!, key: normalized(number!) }));
  const reviews = await prisma.bankTransaction.findMany({ where: { reviewReason: { not: null } }, select: { reviewInvoiceIds: true } });
  const conflicts = new Set(reviews.flatMap((row) => row.reviewInvoiceIds));
  const referenced = new Set<string>();
  // Zwei konkurrierende Eingänge für dieselbe Rechnung bleiben beide zur Prüfung offen.
  const proposals = new Map<string, { id: string; grantSkonto: boolean } | null>();
  for (const transaction of pending) {
    for (const invoice of candidates) {
      if (!invoice.number || !hasInvoiceReference(transaction.description, invoice.number)) continue;
      if (referenced.has(invoice.id)) conflicts.add(invoice.id);
      referenced.add(invoice.id);
    }
    if (!scope.has(transaction.fingerprint) || transaction.manualOnly || transaction.reviewReason) continue;
    const [best] = suggestMatches({
      ...transaction, amount: Number(transaction.amount),
      payerCustomerId: owners.get(normalized(transaction.counterpartyIban ?? "")),
    }, candidates);
    if (best?.confidence !== "AUTO") continue;
    const compact = normalized(transaction.description);
    if (closed.some(({ number, key }) => compact.includes(key) && hasInvoiceReference(transaction.description, number))) continue;
    proposals.set(best.invoiceId, proposals.has(best.invoiceId) ? null : { id: transaction.id, grantSkonto: best.grantSkonto });
  }
  let matched = 0;
  for (const [invoiceId, proposal] of proposals) {
    if (!proposal || conflicts.has(invoiceId)) continue;
    try {
      await reconcileBankTransaction(proposal.id, invoiceId, userId, proposal.grantSkonto, true);
      matched++;
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 409)) throw error;
    }
  }
  return matched;
}

export async function importElbaCsv(text: string, filename: string, userId: string, configuredIban?: string) {
  const parsed = parseElbaCsv(text);
  const filenameIban = filename.toUpperCase().match(/AT\d{18}/)?.[0] ?? null;
  const accountIban = filenameIban ?? configuredIban?.replace(/\s/g, "").toUpperCase() ?? null;
  const rows = parsed.filter((row) => row.amount !== 0);
  const data = rows.map((row) => ({
    ...row, fingerprint: fingerprint(accountIban, row), accountIban,
    accountKey: cleanIban(accountIban) || "unknown", importedById: userId,
  }));
  const { added, held } = await prisma.$transaction(async tx => {
    const { accepted, held } = await filterOverlaps(tx, data, true);
    return { added: await insertBankRows(accepted, [], tx), held };
  }, { timeout: 30000 });
  const pending = added.filter((item) => Number(item.amount) > 0 && !item.ignoredAt);
  const automaticMatches = await autoReconcile(pending.map((item) => item.fingerprint), userId);
  return {
    parsedRows: parsed.length,
    incomingRows: rows.filter((row) => row.amount > 0).length,
    importedRows: added.length,
    held, duplicateRows: rows.length - added.length - held,
    automaticMatches,
    unresolved: pending.length - automaticMatches,
  };
}

export async function reconcileBankTransaction(
  bankTransactionId: string,
  invoiceId: string,
  userId: string | null,
  grantSkonto = false,
  automatic = false,
  revision?: number,
) {
  const transaction = await prisma.bankTransaction.findUnique({
    where: { id: bankTransactionId },
    include: { payment: { select: { id: true } } },
  });
  if (!transaction) throw new ApiError(404, "Bankumsatz nicht gefunden");
  if (transaction.payment) throw new ApiError(409, "Bankumsatz wurde bereits zugeordnet");
  if (transaction.reviewReason) throw new ApiError(409, "Bitte zuerst die Bankkorrektur prüfen.");
  if (transaction.ignoredAt) throw new ApiError(409, "Bitte den ignorierten Umsatz zuerst wieder öffnen");
  if (transaction.amount.toNumber() <= 0) throw new ApiError(400, "Nur Zahlungseingänge können zugeordnet werden");
  if (transaction.currency !== "EUR") throw new ApiError(400, "Derzeit können nur EUR-Zahlungen zugeordnet werden");
  return recordPayment(invoiceId, {
    amount: Number(transaction.amount),
    date: transaction.bookingDate,
    method: "BANK_TRANSFER",
    reference: transaction.paymentReference ?? transaction.description.slice(0, 500),
    note: [automatic ? "Automatisch" : "Manuell", "abgeglichen über", transaction.source === "OPEN_BANKING" ? "open-banking.io" : "ELBA-CSV"].join(" "),
    automatic,
    grantSkonto: grantSkonto || undefined,
    bankTransactionId, bankRevision: revision ?? transaction.revision,
  }, userId);
}

export async function ignoreBankTransaction(id: string) {
  const transaction = await prisma.bankTransaction.findUnique({ where: { id }, include: { payment: true } });
  if (!transaction) throw new ApiError(404, "Bankumsatz nicht gefunden");
  if (transaction.payment) throw new ApiError(409, "Ein bereits zugeordneter Umsatz kann nicht ignoriert werden");
  return prisma.bankTransaction.update({ where: { id, payment: null, reviewReason: null }, data: { ignoredAt: new Date(), manualOnly: true } });
}

export async function reopenBankTransaction(id: string) {
  return prisma.bankTransaction.update({ where: { id, payment: null, ignoredAt: { not: null } }, data: { ignoredAt: null, exclusionReason: null, exclusionOverride: true, manualOnly: true } });
}

export async function getReconciliationData(transactionId?: string) {
  const [unresolvedTransactions, completedTransactions, invoices, owners, reviews, run] = await Promise.all([
    prisma.bankTransaction.findMany({
      where: { id: transactionId, reviewReason: null, amount: { gt: 0 }, payment: null, ignoredAt: null },
      orderBy: [{ bookingDate: "desc" }, { createdAt: "desc" }],
      take: 500,
      include: { payment: { include: { invoice: { select: { id: true, number: true, customerName: true } } } } },
    }),
    prisma.bankTransaction.findMany({
      where: { amount: { gt: 0 }, OR: [{ payment: { isNot: null } }, { ignoredAt: { not: null } }] },
      orderBy: [{ bookingDate: "desc" }, { createdAt: "desc" }],
      take: 30,
      include: { payment: { include: { invoice: { select: { id: true, number: true, customerName: true } } } } },
    }),
    invoiceCandidates(),
    payerHistory(),
    bankReviews(),
    prisma.bankReconciliationRun.findUnique({ where: { id: "singleton" } }),
  ]);
  const transactions = [...unresolvedTransactions, ...completedTransactions];
  const candidates = invoices.map(toCandidate);
  return {
    reviews,
    lastRun: run ? {
      finishedAt: run.finishedAt?.toISOString() ?? null, running: !!run.claimedAt,
      imported: run.imported, matched: run.matched, error: run.error,
    } : null,
    invoices: candidates.map((invoice) => ({
      id: invoice.id,
      number: invoice.number!,
      customerName: invoice.customerName,
      openAmount: openAmount(invoice),
    })),
    transactions: transactions.map((transaction) => ({
      id: transaction.id, revision: transaction.revision,
      source: transaction.source,
      accountIban: transaction.accountIban,
      bookingDate: transaction.bookingDate.toISOString(),
      amount: Number(transaction.amount),
      currency: transaction.currency,
      description: transaction.description,
      counterpartyName: transaction.counterpartyName,
      counterpartyIban: transaction.counterpartyIban,
      paymentReference: transaction.paymentReference,
      exclusionReason: transaction.exclusionReason,
      ignoredAt: transaction.ignoredAt?.toISOString() ?? null,
      payment: transaction.payment ? {
        id: transaction.payment.id,
        invoiceId: transaction.payment.invoice.id,
        invoiceNumber: transaction.payment.invoice.number,
        customerName: transaction.payment.invoice.customerName,
      } : null,
      suggestions: transaction.payment || transaction.ignoredAt || transaction.currency !== "EUR" ? [] : suggestMatches({
        payerCustomerId: owners.get(normalized(transaction.counterpartyIban ?? "")),
        amount: Number(transaction.amount),
        bookingDate: transaction.bookingDate,
        description: transaction.description,
        paymentReference: transaction.paymentReference,
        counterpartyName: transaction.counterpartyName,
      }, candidates),
    })),
  };
}
