import { NextResponse, type NextRequest } from "next/server";
import { ApiError, handleApiError, requireAdmin } from "@/lib/api-helpers";
import { bankHistory } from "@/lib/bank-history";
import { readStatement, withClient } from "@/lib/open-banking";
import { bankHistorySchema } from "@/lib/validation";

export async function POST(req: NextRequest) {
  try {
    const session = await requireAdmin();
    const parsed = bankHistorySchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) throw new ApiError(400, "Bitte Konto, Zeitraum und Auswahl prüfen.");
    const { query, confirmation } = parsed.data;
    const statement = await withClient(client => readStatement(client, query));
    return NextResponse.json(await bankHistory(statement, session.user.id, confirmation));
  } catch (error) {
    return handleApiError(error);
  }
}
