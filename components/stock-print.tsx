"use client";

export function StockPrint() {
  return (
    <button
      type="button"
      onClick={() => window.print()}
      className="rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium hover:bg-gray-50 print:hidden"
    >
      Zählliste drucken
    </button>
  );
}
