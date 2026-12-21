import { NextResponse, type NextRequest } from "next/server";
import { ApiError, handleApiError, requireAdmin } from "@/lib/api-helpers";
import { clearBankSettings, saveBankSettings } from "@/lib/open-banking";
import { openBankingSettingsSchema } from "@/lib/validation";

export async function PUT(req: NextRequest) {
  try {
    await requireAdmin();
    const parsed = openBankingSettingsSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) throw new ApiError(400, "Bitte Zugangsdaten oder Importbeginn prüfen.");
    return NextResponse.json(await saveBankSettings(parsed.data));
  } catch (error) {
    return handleApiError(error);
  }
}

export async function DELETE() {
  try {
    await requireAdmin();
    return NextResponse.json(await clearBankSettings());
  } catch (error) {
    return handleApiError(error);
  }
}
