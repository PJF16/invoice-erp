import { NextResponse, type NextRequest } from "next/server";
import { ApiError, handleApiError, requireModule } from "@/lib/api-helpers";
import { importBankAccount } from "@/lib/open-banking";
import { openBankingImportSchema } from "@/lib/validation";

export async function POST(req: NextRequest) {
  try {
    const session = await requireModule("INVOICES");
    const parsed = openBankingImportSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) throw new ApiError(400, "Bitte Konto und Zeitraum prüfen");
    return NextResponse.json(await importBankAccount(parsed.data, session.user.id), { status: 201 });
  } catch (error) {
    return handleApiError(error);
  }
}
