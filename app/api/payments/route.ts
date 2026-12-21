import { NextResponse, type NextRequest } from "next/server";
import { ApiError, handleApiError, requireModule } from "@/lib/api-helpers";
import { paymentByNumberSchema } from "@/lib/validation";
import { recordPayment } from "@/lib/payments";
import { prisma } from "@/lib/prisma";

export async function POST(req: NextRequest) {
  try {
    const session = await requireModule("INVOICES");
    const parsed = paymentByNumberSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) throw new ApiError(400, "Rechnungsnummer und Zahlungsdaten prüfen");
    const { invoiceNumber, ...input } = parsed.data;
    const invoice = await prisma.invoice.findUnique({ where: { number: invoiceNumber }, select: { id: true } });
    if (!invoice) throw new ApiError(404, "Rechnung nicht gefunden");
    return NextResponse.json(await recordPayment(invoice.id, input, session.user.id), { status: 201 });
  } catch (error) {
    return handleApiError(error);
  }
}
