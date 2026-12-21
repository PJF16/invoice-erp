import { NextResponse, type NextRequest } from "next/server";
import { requireAdmin, handleApiError, ApiError } from "@/lib/api-helpers";
import { prisma } from "@/lib/prisma";
import { bankExclusionSchema } from "@/lib/validation";
import { applyBankExclusions, removeBankRule } from "@/lib/bank-exclusions";

export async function GET() {
  try {
    await requireAdmin();
    const rules = await prisma.bankExclusionRule.findMany({ orderBy: { createdAt: "desc" } });
    return NextResponse.json(rules, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(req: NextRequest) {
  try {
    await requireAdmin();
    const parsed = bankExclusionSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) throw new ApiError(400, "Bitte eine vollständige IBAN oder mindestens drei Zeichen eingeben.");
    const rule = await prisma.bankExclusionRule.upsert({
      where: { accountKey_field_value: parsed.data }, create: parsed.data, update: {},
    });
    return NextResponse.json({ rule, excluded: await applyBankExclusions() }, { status: 201 });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function DELETE(req: NextRequest) {
  try {
    await requireAdmin();
    const id = req.nextUrl.searchParams.get("id");
    if (!id) throw new ApiError(400, "Regel fehlt.");
    const reopened = await removeBankRule(id);
    return NextResponse.json({ ok: true, reopened });
  } catch (error) {
    return handleApiError(error);
  }
}
