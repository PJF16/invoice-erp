import { NextResponse } from "next/server";
import { handleApiError, requireModule } from "@/lib/api-helpers";
import { listBankAccounts } from "@/lib/open-banking";

export async function GET() {
  try {
    await requireModule("INVOICES");
    return NextResponse.json(await listBankAccounts(), { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return handleApiError(error);
  }
}
