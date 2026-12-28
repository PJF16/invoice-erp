"use client";

import { safeFetch as fetch } from "@/lib/client-fetch";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { businessDay } from "@/lib/dates";
import { eur, TAX_TREATMENT_OPTIONS } from "@/lib/format";
import { CustomerSelect } from "@/components/customer-select";
import { SoftwareItemSelect } from "@/components/software-item-select";
import { assessTaxTreatment, SUPPLY_KIND_OPTIONS } from "@/lib/tax-rules";
import { adjustedUnitPrice } from "@/lib/document-totals";
import type { CustomerType, SupplyKind } from "@/lib/generated/prisma/enums";

type FormData = {
  customers: { id: string; name: string; customerNumber: string | null; defaultTaxTreatment: string; email: string | null; countryCode: string; customerType: CustomerType; uid: string | null }[];
  softwareItems: { id: string; name: string; unitPrice: number; unit: string; supplyKind: SupplyKind }[];
};

type Line = {
  key: number;
  softwareItemId: string;
  description: string;
  unitPrice: number;
  priceAdjustmentType: "ABSOLUTE" | "PERCENTAGE";
  priceAdjustmentValue: number;
  priceAdjustmentIsDiscount: boolean;
  quantity: number;
  unit: string;
  taxRate: number;
  supplyKind: SupplyKind;
};

export type RecurringInitial = {
  id: string;
  name: string;
  customerId: string;
  interval: string;
  nextRun: string;
  active: boolean;
  autoSend: boolean;
  taxTreatment: string;
  notes: string | null;
  lines: Omit<Line, "key">[];
};

let keyCounter = 1;

const newLine = (): Line => ({
  key: keyCounter++,
  softwareItemId: "",
  description: "",
  unitPrice: 0,
  priceAdjustmentType: "ABSOLUTE",
  priceAdjustmentValue: 0,
  priceAdjustmentIsDiscount: false,
  quantity: 1,
  unit: "Stk",
  taxRate: 20,
  supplyKind: "SERVICE",
});

export function RecurringForm({ data, initial }: { data: FormData; initial?: RecurringInitial }) {
  const router = useRouter();
  const [name, setName] = useState(initial?.name ?? "");
  const [customerId, setCustomerId] = useState(initial?.customerId ?? "");
  const [interval, setInterval] = useState(initial?.interval ?? "MONTHLY");
  const today = businessDay().toISOString().slice(0, 10);
  const [nextRun, setNextRun] = useState(initial?.nextRun ?? today);
  const [active, setActive] = useState(initial?.active ?? true);
  const [autoSend, setAutoSend] = useState(initial?.autoSend ?? true);
  const [taxTreatment, setTaxTreatment] = useState(initial?.taxTreatment ?? "STANDARD");
  const [notes, setNotes] = useState(initial?.notes ?? "");
  const [lines, setLines] = useState<Line[]>(
    initial ? initial.lines.map((l) => ({ ...l, key: keyCounter++ })) : [newLine()],
  );
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const selectedCustomer = data.customers.find((c) => c.id === customerId);
  const isStandard = taxTreatment === "STANDARD";
  const taxAssessment = selectedCustomer
    ? assessTaxTreatment({
        customerType: selectedCustomer.customerType,
        countryCode: selectedCustomer.countryCode,
        uid: selectedCustomer.uid,
        supplyKinds: lines.map((line) => line.supplyKind),
      })
    : null;

  function updateLine(key: number, patch: Partial<Line>) {
    const nextLines = lines.map((line) => line.key === key ? { ...line, ...patch } : line);
    setLines(nextLines);
    if (selectedCustomer) {
      const assessment = assessTaxTreatment({
        customerType: selectedCustomer.customerType,
        countryCode: selectedCustomer.countryCode,
        uid: selectedCustomer.uid,
        supplyKinds: nextLines.map((line) => line.supplyKind),
      });
      if (assessment.expectedTreatment) setTaxTreatment(assessment.expectedTreatment);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    const body = {
      name,
      customerId,
      interval,
      nextRun,
      active,
      autoSend,
      taxTreatment,
      notes: notes || null,
      lines: lines.map((l) => ({
        softwareItemId: l.softwareItemId || null,
        description: l.softwareItemId ? l.description || null : l.description,
        unitPrice: l.softwareItemId ? null : l.unitPrice,
        priceAdjustmentType: l.priceAdjustmentType,
        priceAdjustmentValue: l.softwareItemId ? l.priceAdjustmentValue : 0,
        priceAdjustmentIsDiscount: l.priceAdjustmentIsDiscount,
        quantity: l.quantity,
        unit: l.unit,
        taxRate: l.taxRate,
        supplyKind: l.supplyKind,
      })),
    };
    const res = await fetch(
      initial ? `/api/recurring-invoices/${initial.id}` : "/api/recurring-invoices",
      {
        method: initial ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
    );
    setLoading(false);
    if (res.ok) {
      router.push("/recurring");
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
          <div>
            <label className={label}>Name der Vorlage *</label>
            <input required value={name} onChange={(e) => setName(e.target.value)} placeholder="z.B. Wartungsvertrag Müller GmbH" className={`${input} mt-1`} />
          </div>
          <div>
            <label className={label}>Kunde *</label>
            <CustomerSelect
              customers={data.customers}
              required
              value={customerId}
              onValueChange={(id) => {
                setCustomerId(id);
                const customer = data.customers.find((entry) => entry.id === id);
                if (customer) {
                  const assessment = assessTaxTreatment({
                    customerType: customer.customerType,
                    countryCode: customer.countryCode,
                    uid: customer.uid,
                    supplyKinds: lines.map((line) => line.supplyKind),
                  });
                  setTaxTreatment(assessment.expectedTreatment ?? customer.defaultTaxTreatment);
                }
              }}
              className="mt-1"
            />
          </div>
          {taxAssessment && (
            <div className="lg:col-span-3 rounded-lg bg-blue-50 px-3 py-2 text-xs text-blue-900">
              <span className="font-semibold">Steuerprüfung:</span> {taxAssessment.reason}
              {taxAssessment.warnings.map((warning) => <div key={warning} className="mt-1 text-amber-800">⚠ {warning}</div>)}
            </div>
          )}
          <div>
            <label className={label}>Steuerbehandlung</label>
            <select value={taxTreatment} onChange={(e) => setTaxTreatment(e.target.value)} className={`${input} mt-1`}>
              {TAX_TREATMENT_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className={label}>Intervall</label>
            <select value={interval} onChange={(e) => setInterval(e.target.value)} className={`${input} mt-1`}>
              <option value="MONTHLY">Monatlich</option>
              <option value="QUARTERLY">Quartalsweise</option>
              <option value="YEARLY">Jährlich</option>
            </select>
          </div>
          <div>
            <label className={label}>Nächste Ausführung *</label>
            <input type="date" required min={today} value={nextRun} onChange={(e) => setNextRun(e.target.value)} className={`${input} mt-1`} />
            {nextRun && nextRun < today && (
              <p role="alert" className="mt-1 text-xs text-red-700">Der Termin liegt in der Vergangenheit. Bitte das Jahr prüfen und heute oder einen späteren Tag wählen.</p>
            )}
            {lines.some((line) => line.supplyKind === "GOODS") && (
              <p className="mt-1 text-xs text-gray-600">Bei Waren gilt der Periodenbeginn als Lieferdatum.</p>
            )}
          </div>
          <div className="flex flex-col justify-end gap-2 pb-1">
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
              Aktiv
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={autoSend} onChange={(e) => setAutoSend(e.target.checked)} />
              Automatisch per E-Mail versenden
            </label>
            {autoSend && selectedCustomer && !selectedCustomer.email && (
              <p className="text-xs text-red-600">Dieser Kunde hat keine E-Mail-Adresse!</p>
            )}
          </div>
        </div>
      </section>

      <section className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
        <h2 className="mb-1 text-sm font-semibold">Positionen</h2>
        <p className="mb-4 text-xs text-gray-500">
          Gespeicherte Softwareartikel und Dienstleistungen übernehmen Preis und Bezeichnung bei jeder Erzeugung automatisch vom
          Artikel. Ein Aufschlag oder Rabatt wird dann auf den jeweils aktuellen Artikelpreis angewendet.
        </p>
        <div className="space-y-4">
          {lines.map((line, idx) => {
            const software = data.softwareItems.find((s) => s.id === line.softwareItemId);
            const unitPriceWithAdjustment = software ? adjustedUnitPrice(software.unitPrice, line) : 0;
            return (
              <div key={line.key} className="rounded-lg border border-gray-200 p-4">
                <div className="mb-3 flex items-center justify-between">
                  <span className="text-xs font-semibold text-gray-400">Position {idx + 1}</span>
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
                <div className="grid gap-4 md:grid-cols-2">
                  <div>
                    <label className={label}>Software / Dienstleistung (optional)</label>
                    <SoftwareItemSelect
                      items={data.softwareItems}
                      value={line.softwareItemId}
                      onValueChange={(softwareItemId) => {
                        const s = data.softwareItems.find((x) => x.id === softwareItemId);
                        updateLine(line.key, {
                          softwareItemId,
                          unit: s?.unit ?? line.unit,
                          priceAdjustmentValue: softwareItemId ? line.priceAdjustmentValue : 0,
                          supplyKind: s?.supplyKind ?? "SERVICE",
                        });
                      }}
                      allowFreeText
                      className="mt-1"
                    />
                  </div>
                  <div>
                    <label className={label}>
                      {line.softwareItemId ? "Zusätzliche Beschreibung (optional)" : "Bezeichnung *"}
                    </label>
                    <textarea
                      required={!line.softwareItemId}
                      rows={2}
                      value={line.description}
                      onChange={(e) => updateLine(line.key, { description: e.target.value })}
                      className={`${input} mt-1`}
                    />
                  </div>
                </div>
                <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-12">
                  <div className="lg:col-span-2">
                    <label className={label}>Menge *</label>
                    <input
                      type="number"
                      min={0.01}
                      step="0.01"
                      required
                      value={line.quantity}
                      onChange={(e) => updateLine(line.key, { quantity: Number(e.target.value) })}
                      className={`${input} mt-1`}
                    />
                  </div>
                  <div className="lg:col-span-3">
                    <label className={label}>Preis € {line.softwareItemId ? "" : "*"}</label>
                    {line.softwareItemId ? (
                      <p className="mt-2.5 text-sm text-gray-500">
                        {software ? `${eur.format(software.unitPrice)} (vom Artikel)` : "–"}
                      </p>
                    ) : (
                      <input
                        type="number"
                        min={0}
                        step="0.01"
                        required
                        value={line.unitPrice}
                        onChange={(e) => updateLine(line.key, { unitPrice: Number(e.target.value) })}
                        className={`${input} mt-1`}
                      />
                    )}
                  </div>
                  {line.softwareItemId && (
                    <>
                      <div className="lg:col-span-2">
                        <label className={label}>Anpassung</label>
                        <select
                          value={line.priceAdjustmentIsDiscount ? "DISCOUNT" : "SURCHARGE"}
                          onChange={(e) => updateLine(line.key, { priceAdjustmentIsDiscount: e.target.value === "DISCOUNT" })}
                          className={`${input} mt-1`}
                        >
                          <option value="SURCHARGE">Aufschlag</option>
                          <option value="DISCOUNT">Rabatt</option>
                        </select>
                      </div>
                      <div className="lg:col-span-3">
                        <label className={label}>Wert</label>
                        <div className="mt-1 flex gap-2">
                          <input
                            type="number"
                            min={0}
                            step="0.01"
                            value={line.priceAdjustmentValue}
                            onChange={(e) => updateLine(line.key, { priceAdjustmentValue: Number(e.target.value) })}
                            className={input}
                          />
                          <select
                            aria-label="Art der Anpassung"
                            value={line.priceAdjustmentType}
                            onChange={(e) => updateLine(line.key, { priceAdjustmentType: e.target.value as Line["priceAdjustmentType"] })}
                            className="rounded-lg border border-gray-300 px-2 py-2 text-sm"
                          >
                            <option value="ABSOLUTE">€</option>
                            <option value="PERCENTAGE">%</option>
                          </select>
                        </div>
                        {software && (
                          <p className="mt-1 text-xs text-gray-500">
                            Aktuell: {eur.format(unitPriceWithAdjustment)}/{software.unit}
                          </p>
                        )}
                      </div>
                    </>
                  )}
                  <div className="lg:col-span-2">
                    <label className={label}>Leistungsart</label>
                    {!line.softwareItemId ? (
                      <select value={line.supplyKind} onChange={(e) => updateLine(line.key, { supplyKind: e.target.value as SupplyKind })} className={`${input} mt-1`}>
                        {SUPPLY_KIND_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                      </select>
                    ) : (
                      <div className={`${input} mt-1 bg-gray-100 text-gray-600`}>{SUPPLY_KIND_OPTIONS.find((option) => option.value === line.supplyKind)?.label}</div>
                    )}
                  </div>
                  <div className="lg:col-span-2">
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
      </section>

      <section className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
        <label className={label}>Notizen (erscheinen auf jeder erzeugten Rechnung)</label>
        <textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} className={`${input} mt-1`} />
      </section>

      {error && <p className="text-sm text-red-600">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" onClick={() => router.back()} className="rounded-lg border border-gray-300 px-4 py-2 text-sm hover:bg-gray-50">
          Abbrechen
        </button>
        <button
          type="submit"
          disabled={loading}
          className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
        >
          {loading ? "Speichere…" : "Speichern"}
        </button>
      </div>
    </form>
  );
}
