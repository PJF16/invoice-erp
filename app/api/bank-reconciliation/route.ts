import { NextResponse } from "next/server";
import { handleApiError, requireModule } from "@/lib/api-helpers";
import { getReconciliationData } from "@/lib/bank-reconciliation";

export async function GET() {
  try {
    await requireModule("INVOICES");
    return NextResponse.json(await getReconciliationData(), { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return handleApiError(error);
  }
}
