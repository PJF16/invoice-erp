import { NextResponse, type NextRequest } from "next/server";
import { requireModule, handleApiError, ApiError } from "@/lib/api-helpers";
import { bankOverview } from "@/lib/bank-overview";
import { bankFilterSchema } from "@/lib/validation";

export async function GET(req: NextRequest) {
  try {
    await requireModule("INVOICES");
    const filters = bankFilterSchema.safeParse(Object.fromEntries(req.nextUrl.searchParams));
    if (!filters.success) throw new ApiError(400, "Bitte Filter und Zeitraum prüfen.");
    return NextResponse.json(await bankOverview(filters.data), { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return handleApiError(error);
  }
}
