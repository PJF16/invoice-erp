"use client";

import { calculateDocumentTotals, calculateLineAmounts } from "@/lib/document-totals";

import { safeFetch as fetch } from "@/lib/client-fetch";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { eur, toDateInput, TAX_TREATMENT_OPTIONS } from "@/lib/format";
import { CustomerSelect } from "@/components/customer-select";
import { SoftwareItemSelect } from "@/components/software-item-select";
import { assessTaxTreatment, SUPPLY_KIND_OPTIONS } from "@/lib/tax-rules";
import type { CustomerType, SupplyKind } from "@/lib/generated/prisma/enums";
import { DecimalInput } from "@/components/localized-inputs";
import { formatLocalizedDateInput, normalizeDateInput } from "@/lib/localized-input";

export type InvoiceFormData = {
  customers: {
    id: string;
    name: string;
    customerNumber: string | null;
    defaultTaxTreatment: string;
    paymentDays: number | null;
    countryCode: string;
    customerType: CustomerType;
    uid: string | null;
  }[];
  softwareItems: { id: string; name: string; description: string | null; unitPrice: number; unit: string; supplyKind: SupplyKind; catalogType: "SOFTWARE" | "SERVICE" }[];
  hardwareItems: {
    id: string;
    name: string;
    description: string | null;
    supplyKind: SupplyKind;
    stocks: { warehouseId: string; warehouseName: string; quantity: number }[];
  }[];
  warehouses: { id: string; name: string }[];
};

type LineType = "FREE" | "SOFTWARE" | "HARDWARE";

type Line = {
  key: number;
  type: LineType;
  description: string;
  additionalDescription: string;
  quantity: number;
  unit: string;
  unitPrice: number;
  taxRate: number;
  supplyKind: SupplyKind;
  softwareItemId: string;
  itemId: string;
  warehouseId: string;
  sourceMovementId: string;
  sourceDeliveryNoteLineId: string;
};

export type InvoiceInitial = {
  id?: string;
  customerId: string;
  issueDate: string;
  dueDate: string;
  deliveryDate: string | null;
  servicePeriodStart: string | null;
  servicePeriodEnd: string | null;
  taxTreatment: string;
  notes: string | null;
  lines: Omit<Line, "key" | "type" | "additionalDescription">[];
};

let keyCounter = 1;

function newLine(): Line {
  return {
    key: keyCounter++,
    type: "FREE",
    description: "",
    additionalDescription: "",
    quantity: 1,
    unit: "Stk",
    unitPrice: 0,
    taxRate: 20,
    supplyKind: "SERVICE",
    softwareItemId: "",
    itemId: "",
    warehouseId: "",
    sourceMovementId: "",
    sourceDeliveryNoteLineId: "",
  };
}

function addDaysToDateInput(value: string, days: number) {
  const normalized = normalizeDateInput(value);
  if (!normalized) return "";
  const [year, month, day] = normalized.split("-").map(Number);
  const date = new Date(year, month - 1, day);
  date.setDate(date.getDate() + days);
  return formatLocalizedDateInput(toDateInput(date));
}

export function InvoiceForm({
  data,
  initial,
  defaultDueDate,
  defaultPaymentDays = 14,
}: {
  data: InvoiceFormData;
  initial?: InvoiceInitial;
  defaultDueDate?: string;
  defaultPaymentDays?: number;
}) {
  const router = useRouter();
  const isEditing = Boolean(initial?.id);
  const [customerId, setCustomerId] = useState(initial?.customerId ?? "");
  const [taxTreatment, setTaxTreatment] = useState(initial?.taxTreatment ?? "STANDARD");
  const [issueDate, setIssueDate] = useState(() => formatLocalizedDateInput(initial?.issueDate ?? toDateInput(new Date())));
  const [dueDate, setDueDate] = useState(() => {
    if (initial?.dueDate) return formatLocalizedDateInput(initial.dueDate);
    if (defaultDueDate) return formatLocalizedDateInput(defaultDueDate);
    const date = new Date();
    date.setDate(date.getDate() + 14);
    return formatLocalizedDateInput(toDateInput(date));
  });
  const [deliveryDate, setDeliveryDate] = useState(initial?.deliveryDate ? formatLocalizedDateInput(initial.deliveryDate) : "");
  const [periodStart, setPeriodStart] = useState(() => formatLocalizedDateInput(initial?.servicePeriodStart ?? (isEditing ? "" : toDateInput(new Date()))));
  const [periodEnd, setPeriodEnd] = useState(() => formatLocalizedDateInput(initial?.servicePeriodEnd ?? (isEditing ? "" : toDateInput(new Date()))));
  const [notes, setNotes] = useState(initial?.notes ?? "");
  const [lines, setLines] = useState<Line[]>(
    initial
      ? initial.lines.map((l) => {
          const [description, ...additionalLines] = l.description.split("\n");
          return {
            ...l,
            description,
            additionalDescription: additionalLines.join("\n"),
            key: keyCounter++,
            type: l.itemId ? "HARDWARE" : l.softwareItemId ? "SOFTWARE" : ("FREE" as LineType),
          };
        })
      : [newLine()],
  );
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const isStandard = taxTreatment === "STANDARD";
  const hasSourceMovements = lines.some((line) => Boolean(line.sourceMovementId || line.sourceDeliveryNoteLineId));
  const selectedCustomer = data.customers.find((customer) => customer.id === customerId);
  const taxAssessment = selectedCustomer
    ? assessTaxTreatment({
        customerType: selectedCustomer.customerType,
        countryCode: selectedCustomer.countryCode,
        uid: selectedCustomer.uid,
        supplyKinds: lines.map((line) => line.supplyKind),
      })
    : null;

  const totals = useMemo(() => {
    const { netTotal, taxTotal, grossTotal } = calculateDocumentTotals(lines, isStandard);
    return { net: netTotal, tax: taxTotal, gross: grossTotal };
  }, [lines, isStandard]);

  function updateLine(key: number, patch: Partial<Line>) {
    const nextLines = lines.map((line) => line.key === key ? { ...line, ...patch } : line);
    setLines(nextLines);
    const customer = data.customers.find((entry) => entry.id === customerId);
    if (customer) {
      const assessment = assessTaxTreatment({
        customerType: customer.customerType,
        countryCode: customer.countryCode,
        uid: customer.uid,
        supplyKinds: nextLines.map((line) => line.supplyKind),
      });
      if (assessment.expectedTreatment) setTaxTreatment(assessment.expectedTreatment);
    }
  }

  function selectCustomer(id: string) {
    setCustomerId(id);
    const customer = data.customers.find((c) => c.id === id);
    if (customer) {
      const assessment = assessTaxTreatment({
        customerType: customer.customerType,
        countryCode: customer.countryCode,
        uid: customer.uid,
        supplyKinds: lines.map((line) => line.supplyKind),
      });
      setTaxTreatment(assessment.expectedTreatment ?? customer.defaultTaxTreatment);
      setDueDate(addDaysToDateInput(issueDate, customer.paymentDays ?? defaultPaymentDays));
    }
  }

  function changeIssueDate(value: string) {
    setIssueDate(value);
    if (!normalizeDateInput(value)) return;
    const customer = data.customers.find((entry) => entry.id === customerId);
    setDueDate(addDaysToDateInput(value, customer?.paymentDays ?? defaultPaymentDays));
  }

  function selectSoftware(key: number, softwareItemId: string) {
    const item = data.softwareItems.find((s) => s.id === softwareItemId);
    updateLine(key, {
      softwareItemId,
      description: item?.name ?? "",
      additionalDescription: item?.description ?? "",
      unitPrice: item?.unitPrice ?? 0,
      unit: item?.unit ?? "Stk",
      supplyKind: item?.supplyKind ?? "ELECTRONIC_SERVICE",
    });
  }

  function selectHardware(key: number, itemId: string) {
    const item = data.hardwareItems.find((i) => i.id === itemId);
    updateLine(key, {
      itemId,
      description: item?.name ?? "",
      additionalDescription: item?.description ?? "",
      warehouseId: item?.stocks.find((s) => s.quantity > 0)?.warehouseId ?? data.warehouses[0]?.id ?? "",
      supplyKind: item?.supplyKind ?? "GOODS",
    });
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    const body = {
      customerId,
      issueDate,
      dueDate,
      deliveryDate: deliveryDate || null,
      servicePeriodStart: periodStart || null,
      servicePeriodEnd: periodEnd || null,
      taxTreatment,
      notes: notes || null,
      lines: lines.map((l) => ({
        description: [l.description.trim(), l.additionalDescription.trim()].filter(Boolean).join("\n"),
        quantity: l.quantity,
        unit: l.unit,
        unitPrice: l.unitPrice,
        taxRate: l.taxRate,
        supplyKind: l.supplyKind,
        softwareItemId: l.type === "SOFTWARE" ? l.softwareItemId || null : null,
        itemId: l.type === "HARDWARE" ? l.itemId || null : null,
        warehouseId: l.type === "HARDWARE" ? l.warehouseId || null : null,
        sourceMovementId: l.sourceMovementId || null,
        sourceDeliveryNoteLineId: l.sourceDeliveryNoteLineId || null,
      })),
    };
    const res = await fetch(isEditing ? `/api/invoices/${initial!.id}` : "/api/invoices", {
      method: isEditing ? "PATCH" : "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    setLoading(false);
    if (res.ok) {
      const invoice = await res.json();
      router.push(`/invoices/${invoice.id}`);
      router.refresh();
    } else {
      const data = await res.json().catch(() => null);
      setError(data?.error ?? "Speichern fehlgeschlagen");
    }
  }

  const input = "w-full rounded-lg border border-gray-300 px-3 py-2 text-sm";
  const label = "block text-sm font-medium";

  return (
    <form onSubmit={handleSubmit} className="space-y-6">
      <section className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <div className="lg:col-span-2">
            <label className={label}>Kunde *</label>
            <CustomerSelect
              customers={data.customers}
              value={customerId}
              onValueChange={selectCustomer}
              required
              disabled={hasSourceMovements}
              className="mt-1"
            />
            {hasSourceMovements && <p className="mt-1 text-xs text-blue-700">Kunde ist durch die ausgewählten Lagerübergaben vorgegeben.</p>}
          </div>
          <div>
            <label className={label}>Steuerbehandlung</label>
            <select value={taxTreatment} onChange={(e) => setTaxTreatment(e.target.value)} className={`${input} mt-1`}>
              {TAX_TREATMENT_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
            {!isStandard && (
              <p className="mt-1 text-xs text-amber-700">
                Es wird keine österreichische USt ausgewiesen; die Rechnung erhält den passenden gesetzlichen Hinweis.
              </p>
            )}
          </div>
          <div>
            <label className={label}>Rechnungsdatum *</label>
            <input type="text" inputMode="numeric" placeholder="TT.MM.JJJJ" required value={issueDate} onChange={(e) => changeIssueDate(e.target.value)} className={`${input} mt-1`} />
          </div>
          <div>
            <label className={label}>Fällig am *</label>
            <input type="text" inputMode="numeric" placeholder="TT.MM.JJJJ" required value={dueDate} onChange={(e) => setDueDate(e.target.value)} className={`${input} mt-1`} />
            {customerId && (
              <p className="mt-1 text-xs text-gray-500">
                Zahlungsziel: {data.customers.find((entry) => entry.id === customerId)?.paymentDays ?? defaultPaymentDays} Tage
                {data.customers.find((entry) => entry.id === customerId)?.paymentDays == null ? " (Firmenstandard)" : " (kundenspezifisch)"}
              </p>
            )}
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className={label}>Leistung von</label>
              <input type="text" inputMode="numeric" placeholder="TT.MM.JJJJ" value={periodStart} onChange={(e) => setPeriodStart(e.target.value)} className={`${input} mt-1`} />
            </div>
            <div>
              <label className={label}>bis</label>
              <input type="text" inputMode="numeric" placeholder="TT.MM.JJJJ" value={periodEnd} onChange={(e) => setPeriodEnd(e.target.value)} className={`${input} mt-1`} />
            </div>
          </div>
          <div>
            <label className={label}>Lieferdatum (Waren)</label>
            <input type="text" inputMode="numeric" placeholder="TT.MM.JJJJ" value={deliveryDate} onChange={(e) => setDeliveryDate(e.target.value)} className={`${input} mt-1`} />
          </div>
          {taxAssessment && (
            <div className="lg:col-span-3 rounded-lg bg-blue-50 px-3 py-2 text-xs text-blue-900">
              <span className="font-semibold">Steuerprüfung:</span> {taxAssessment.reason}
              {taxAssessment.expectedTreatment && taxAssessment.expectedTreatment !== taxTreatment && (
                <span className="ml-1 font-semibold text-amber-800">Auswahl bitte anpassen.</span>
              )}
              {taxAssessment.warnings.map((warning) => <div key={warning} className="mt-1 text-amber-800">⚠ {warning}</div>)}
            </div>
          )}
        </div>
      </section>

      <section className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
        <h2 className="mb-4 text-sm font-semibold">Positionen</h2>
        <div className="space-y-4">
          {lines.map((line, idx) => {
            const hardwareItem = data.hardwareItems.find((i) => i.id === line.itemId);
            const stock = hardwareItem?.stocks.find((s) => s.warehouseId === line.warehouseId);
            return (
              <div key={line.key} className="rounded-lg border border-gray-200 p-4">
                <div className="mb-3 flex items-center justify-between">
                  <span className="text-xs font-semibold text-gray-400">Position {idx + 1}</span>
                  <div className="flex items-center gap-2">
                    <select
                      value={line.type}
                      disabled={Boolean(line.sourceMovementId || line.sourceDeliveryNoteLineId)}
                      onChange={(e) =>
                        updateLine(line.key, {
                          type: e.target.value as LineType,
                          softwareItemId: "",
                          itemId: "",
                          warehouseId: "",
                          supplyKind: e.target.value === "HARDWARE" ? "GOODS" : e.target.value === "SOFTWARE" ? "ELECTRONIC_SERVICE" : "SERVICE",
                        })
                      }
                      className="rounded-lg border border-gray-300 px-2 py-1 text-xs disabled:bg-gray-100 disabled:text-gray-500"
                    >
                      <option value="FREE">Freitext</option>
                      <option value="SOFTWARE">Software / Dienstleistung</option>
                      <option value="HARDWARE">Hardware (Lager)</option>
                    </select>
                    {lines.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setLines((prev) => prev.filter((l) => l.key !== line.key))}
                        className="rounded-lg border border-red-200 px-2 py-1 text-xs text-red-600 hover:bg-red-50"
                      >
                        Entfernen
                      </button>
                    )}
                  </div>
                </div>

                <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
                  {line.type === "SOFTWARE" && (
                    <div className="xl:col-span-2">
                      <label className={label}>Software / Dienstleistung</label>
                      <SoftwareItemSelect
                        items={data.softwareItems}
                        required
                        value={line.softwareItemId}
                        onValueChange={(softwareItemId) => selectSoftware(line.key, softwareItemId)}
                        className="mt-1"
                      />
                    </div>
                  )}
                  {line.type === "HARDWARE" && (
                    <>
                      <div className="xl:col-span-2">
                        <label className={label}>Hardware-Artikel</label>
                        <select
                          required
                          disabled={Boolean(line.sourceMovementId || line.sourceDeliveryNoteLineId)}
                          value={line.itemId}
                          onChange={(e) => selectHardware(line.key, e.target.value)}
                          className={`${input} mt-1 disabled:bg-gray-100 disabled:text-gray-500`}
                        >
                          <option value="">– wählen –</option>
                          {data.hardwareItems.map((i) => (
                            <option key={i.id} value={i.id}>
                              {i.name}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="xl:col-span-2">
                        <label className={label}>Lager (Ausbuchung)</label>
                        {line.sourceDeliveryNoteLineId && !line.warehouseId ? <div className={`${input} mt-1 bg-blue-50 text-blue-700`}>Direktversand – keine Lagerbuchung</div> : <select
                          required
                          disabled={Boolean(line.sourceMovementId || line.sourceDeliveryNoteLineId)}
                          value={line.warehouseId}
                          onChange={(e) => updateLine(line.key, { warehouseId: e.target.value })}
                          className={`${input} mt-1 disabled:bg-gray-100 disabled:text-gray-500`}
                        >
                          <option value="">– wählen –</option>
                          {data.warehouses.map((w) => (
                            <option key={w.id} value={w.id}>
                              {w.name}
                            </option>
                          ))}
                        </select>}
                        {stock && (
                          <p className={`mt-1 text-xs ${stock.quantity < line.quantity ? "text-red-600" : "text-gray-500"}`}>
                            Bestand: {stock.quantity}
                          </p>
                        )}
                      </div>
                    </>
                  )}

                  <div className="xl:col-span-2">
                    <label className={label}>Bezeichnung *</label>
                    <input
                      required
                      value={line.description}
                      onChange={(e) => updateLine(line.key, { description: e.target.value })}
                      className={`${input} mt-1`}
                    />
                  </div>
                  <div className="xl:col-span-2">
                    <label className={label}>Zusätzliche Beschreibung (optional)</label>
                    <textarea
                      rows={2}
                      value={line.additionalDescription}
                      onChange={(e) => updateLine(line.key, { additionalDescription: e.target.value })}
                      placeholder="Erscheint unterhalb der Artikelbezeichnung"
                      className={`${input} mt-1 resize-y`}
                    />
                  </div>
                  <div>
                    <label className={label}>Menge *</label>
                    <DecimalInput
                      min={line.type === "HARDWARE" ? 1 : 0.01}
                      required
                      disabled={Boolean(line.sourceMovementId || line.sourceDeliveryNoteLineId)}
                      value={line.quantity}
                      onValueChange={(quantity) => updateLine(line.key, { quantity })}
                      integer={line.type === "HARDWARE"}
                      className={`${input} mt-1 disabled:bg-gray-100 disabled:text-gray-500`}
                    />
                  </div>
                  <div>
                    <label className={label}>Einheit</label>
                    <input
                      value={line.unit}
                      onChange={(e) => updateLine(line.key, { unit: e.target.value })}
                      className={`${input} mt-1`}
                    />
                  </div>
                  <div>
                    <label className={label}>Einzelpreis € *</label>
                    <DecimalInput
                      allowNegative
                      required
                      value={line.unitPrice}
                      onValueChange={(unitPrice) => updateLine(line.key, { unitPrice })}
                      className={`${input} mt-1`}
                    />
                  </div>
                  <div>
                    <label className={label}>Leistungsart</label>
                    {line.type === "FREE" ? (
                      <select
                        value={line.supplyKind}
                        onChange={(e) => updateLine(line.key, { supplyKind: e.target.value as SupplyKind })}
                        className={`${input} mt-1`}
                      >
                        {SUPPLY_KIND_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                      </select>
                    ) : (
                      <div className={`${input} mt-1 bg-gray-100 text-gray-600`}>
                        {SUPPLY_KIND_OPTIONS.find((option) => option.value === line.supplyKind)?.label}
                      </div>
                    )}
                  </div>
                  <div>
                    <label className={label}>USt</label>
                    {isStandard ? (
                      <select
                        value={line.taxRate}
                        onChange={(e) => updateLine(line.key, { taxRate: Number(e.target.value) })}
                        className={`${input} mt-1`}
                      >
                        <option value={20}>20%</option>
                        <option value={13}>13%</option>
                        <option value={10}>10%</option>
                        <option value={0}>0%</option>
                      </select>
                    ) : (
                      <div className={`${input} mt-1 bg-gray-100 text-gray-500`}>–</div>
                    )}
                  </div>
                </div>
                {(line.sourceMovementId || line.sourceDeliveryNoteLineId) && (
                  <p className="mt-2 text-xs text-blue-700">
                    {line.warehouseId ? "Bereits aus dem Lager gebucht – beim Finalisieren erfolgt keine zweite Ausbuchung." : "Direktlieferung – beim Finalisieren erfolgt keine Lagerbuchung."}
                  </p>
                )}
                <p className="mt-2 text-right text-sm text-gray-500">
                  Netto: <span className="font-semibold text-gray-900">{eur.format(calculateLineAmounts(line).lineNet)}</span>
                </p>
              </div>
            );
          })}
        </div>
        <button
          type="button"
          onClick={() => setLines((prev) => [...prev, newLine()])}
          className="mt-4 rounded-lg border border-gray-300 px-4 py-2 text-sm hover:bg-gray-50"
        >
          + Position hinzufügen
        </button>
        <p className="mt-2 text-xs text-gray-500">
          Für Rabatte eine Freitextposition mit negativem Einzelpreis (z. B. -10,00 €) anlegen.
          Leistungsart und Steuersatz der rabattierten Position übernehmen.
        </p>
      </section>

      <section className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className={label}>Notizen (erscheinen auf der Rechnung)</label>
            <textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} className={`${input} mt-1`} />
          </div>
          <div className="flex flex-col items-end justify-end gap-1 text-sm">
            <p>
              Netto: <span className="font-semibold tabular-nums">{eur.format(totals.net)}</span>
            </p>
            <p>
              USt: <span className="font-semibold tabular-nums">{eur.format(totals.tax)}</span>
            </p>
            <p className="text-lg">
              Brutto: <span className="font-bold tabular-nums">{eur.format(totals.gross)}</span>
            </p>
          </div>
        </div>
      </section>

      {error && <p className="text-sm text-red-600">{error}</p>}
      <div className="flex justify-end gap-2">
        <button
          type="button"
          onClick={() => router.back()}
          className="rounded-lg border border-gray-300 px-4 py-2 text-sm hover:bg-gray-50"
        >
          Abbrechen
        </button>
        <button
          type="submit"
          disabled={loading}
          className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
        >
          {loading ? "Speichere…" : "Als Entwurf speichern"}
        </button>
      </div>
    </form>
  );
}
