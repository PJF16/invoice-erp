import assert from "node:assert/strict";
import test from "node:test";
import { parseElbaCsv, suggestMatches, type MatchCandidate } from "../lib/bank-reconciliation";

const invoice = (overrides: Partial<MatchCandidate> = {}): MatchCandidate => ({
  id: "invoice-1",
  number: "RE-2025/0042",
  customerName: "Mustermann Beratung GmbH",
  issueDate: new Date("2025-09-01T12:00:00Z"),
  dueDate: new Date("2025-09-15T12:00:00Z"),
  grossTotal: 120,
  paidTotal: 0,
  skontoGranted: 0,
  skontoPercent: 0,
  skontoDays: 0,
  ...overrides,
});

test("liest das kopflose ELBA-Format samt BOM und Auftraggeberdaten", () => {
  const csv = '\uFEFF02.09.2025;"Auftraggeber: Max Mustermann Zahlungsreferenz: RE-2025/0042 IBAN Auftraggeber: AT001234567890123456 BIC Auftraggeber: TESTATXX";02.09.2025;120,00;EUR;02.09.2025 08:55:55:943\n';
  const [row] = parseElbaCsv(csv);
  assert.equal(row.amount, 120);
  assert.equal(row.counterpartyName, "Max Mustermann");
  assert.equal(row.paymentReference, "RE-2025/0042");
  assert.equal(row.counterpartyIban, "AT001234567890123456");
});

test("verarbeitet Semikolons, Zeilenumbrüche und doppelte Anführungszeichen in Textfeldern", () => {
  const csv = '02.09.2025;"Auftraggeber: Max; Mustermann Zahlungsreferenz: Rechnung ""42""\nDanke IBAN Auftraggeber: AT001234567890123456";02.09.2025;1.234,56;EUR;ref\n';
  const [row] = parseElbaCsv(csv);
  assert.equal(row.amount, 1234.56);
  assert.match(row.description, /Max; Mustermann/);
  assert.match(row.description, /"42"/);
});

test("ordnet Rechnungsnummer und passenden Betrag automatisch zu", () => {
  const suggestions = suggestMatches({
    amount: 120,
    bookingDate: new Date("2025-09-10T12:00:00Z"),
    description: "Auftraggeber: Mustermann Beratung GmbH Zahlungsreferenz: RE-2025/0042",
    paymentReference: "RE-2025/0042",
    counterpartyName: "Mustermann Beratung GmbH",
  }, [invoice()]);
  assert.equal(suggestions[0]?.invoiceId, "invoice-1");
  assert.equal(suggestions[0]?.confidence, "AUTO");
});

test("verwechselt eine Rechnungsnummer nicht mit einer längeren Ziffernfolge", () => {
  const suggestions = suggestMatches({
    amount: 80,
    bookingDate: new Date("2025-09-10T12:00:00Z"),
    description: "Zahlungsreferenz: XRE-2025/00421Y",
    counterpartyName: null,
  }, [invoice()]);
  assert.equal(suggestions.length, 0);
});

test("macht bei passendem Betrag und Kundennamen nur einen Vorschlag", () => {
  const suggestions = suggestMatches({
    amount: 120,
    bookingDate: new Date("2025-09-10T12:00:00Z"),
    description: "Auftraggeber: Mustermann Beratung",
    counterpartyName: "Mustermann Beratung GmbH",
  }, [invoice()]);
  assert.equal(suggestions[0]?.confidence, "SUGGESTION");
  assert.ok((suggestions[0]?.score ?? 0) >= 50);
});

test("erkennt einen fristgerechten Skontobetrag", () => {
  const suggestions = suggestMatches({
    amount: 117.6,
    bookingDate: new Date("2025-09-08T12:00:00Z"),
    description: "Zahlungsreferenz RE 2025 0042",
    counterpartyName: "Mustermann Beratung GmbH",
  }, [invoice({ skontoPercent: 2, skontoDays: 10 })]);
  assert.equal(suggestions[0]?.confidence, "AUTO");
  assert.equal(suggestions[0]?.grantSkonto, true);
});

const receipt = {
  amount: 120, bookingDate: new Date("2025-09-10T12:00:00Z"),
  description: "RE-2025/0042", counterpartyName: "Mustermann Beratung GmbH",
};

test("frühere IBAN bevorzugt bei gleichem Betrag den richtigen Kunden, bleibt aber ein Vorschlag", () => {
  const candidates = [invoice({ customerId: "a" }), invoice({ id: "2", number: "RE-2025/0043", customerId: "b" })];
  const [best] = suggestMatches({ ...receipt, description: "Danke", payerCustomerId: "b" }, candidates);
  assert.equal(best.invoiceId, "2");
  assert.equal(best.confidence, "SUGGESTION");
  assert.match(best.reasons.join(), /IBAN/);
});

test("Teilbeträge, Sammelzahlungen, abweichende IBAN und gekürzte Nummern nie automatisch zuordnen", () => {
  const candidates = [invoice({ customerId: "a" }), invoice({ id: "2", number: "RE-2025/0043", customerId: "b" })];
  for (const change of [
    { amount: 60 }, { counterpartyName: "Andere Firma" }, { payerCustomerId: "b" }, { payerCustomerId: null },
    { description: "RE-2025/0042 und RE-2025/0043" },
    { description: "RE-2025/0042 und RE-2025/0099" },
    { description: "RE-2025/42" }, { bookingDate: new Date("2025-08-31") },
  ]) {
    const suggestions = suggestMatches({ ...receipt, ...change }, candidates);
    assert.ok(suggestions.length > 0);
    assert.ok(suggestions.every((s) => s.confidence === "SUGGESTION"));
  }
});

test("Restzahlung nach Teilzahlung und Skontofrist kalendertaggenau prüfen", () => {
  assert.equal(suggestMatches({ ...receipt, amount: 70 }, [invoice({ paidTotal: 50 })])[0].confidence, "AUTO");
  const discounted = invoice({ skontoPercent: 2, skontoDays: 9 });
  assert.equal(suggestMatches({ ...receipt, amount: 117.6 }, [discounted])[0].grantSkonto, true);
  assert.equal(suggestMatches({ ...receipt, bookingDate: new Date("2025-09-11"), amount: 117.6 }, [discounted])[0].confidence, "SUGGESTION");
});

test("erkennt den Standardnummernkreis ohne Präfix auch im Freitext", () => {
  const [best] = suggestMatches({ ...receipt, description: "Rechnung 2025-042" }, [invoice({ number: "2025-042" })]);
  assert.equal(best.confidence, "AUTO");
});

test("ELBA-Ausgänge verwenden Empfängerdaten und behalten das Vorzeichen", () => {
  const [row] = parseElbaCsv('02.09.2025;"Empfänger: Beispiel GmbH Verwendungszweck: Miete IBAN Empfänger: AT001234567890123456 BIC Empfänger: TESTATXX";02.09.2025;-120,00;EUR;X');
  assert.equal(row.amount, -120);
  assert.equal(row.counterpartyName, "Beispiel GmbH");
  assert.equal(row.counterpartyIban, "AT001234567890123456");
  assert.equal(row.paymentReference, "Miete");
});

test("Eigenüberweisungen und eigene Regeln sind kontospezifisch und unabhängig von der Schreibweise", async () => {
  const { exclusionReason } = await import("../lib/bank-exclusions");
  const own = new Set(["AT123456"]);
  const row = { accountKey: "a", description: "Umbuchung", counterpartyIban: "at 1234 56" };
  assert.match(exclusionReason(row, [], own)!, /Eigenüberweisung/);
  const external = { ...row, counterpartyIban: "AT1234567" };
  const rule = { field: "TEXT", value: "umbuch", accountKey: "b" };
  assert.equal(exclusionReason(external, [rule], own), null);
  assert.match(exclusionReason(external, [{ ...rule, accountKey: "a" }], own)!, /Buchungstext/);
  assert.match(exclusionReason({ ...external, description: "EIGENÜBERWEISUNG" }, [], own)!, /Eigenüberweisung/);
  assert.match(exclusionReason(external, [{ field: "IBAN", value: "AT1234567", accountKey: "" }], own)!, /Gegenkonto/);
});

test("ELBA verwirft mehrdeutige Beträge vor dem Import", () => {
  for (const amount of ["1.20", "120.00", "1.200", "", "1e2", "0,005", "1.23,00"]) {
    assert.throws(() => parseElbaCsv("02.09.2025;Text;02.09.2025;" + amount + ";EUR;ref"), /Betrag/);
  }
});

test("mehrdeutige Referenzen und nur ähnliche oder fehlende Namen bleiben manuell", () => {
  const candidate = invoice({ number: "2026-123", customerName: "Müller EDV GmbH" });
  for (const description of ["2026-123-45", "2026-123/124", "2026-123 + 124"]) {
    assert.equal(suggestMatches({ ...receipt, description, counterpartyName: candidate.customerName }, [candidate])[0].confidence, "SUGGESTION");
  }
  for (const counterpartyName of [null, "Müller Bau GmbH"]) {
    assert.equal(suggestMatches({ ...receipt, description: "2026-123", counterpartyName }, [candidate])[0].confidence, "SUGGESTION");
  }
});
