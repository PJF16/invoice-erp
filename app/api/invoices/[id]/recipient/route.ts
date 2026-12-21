import { NextResponse, type NextRequest } from "next/server";
import { ApiError, handleApiError, requireModule } from "@/lib/api-helpers";
import { correctInvoiceRecipient } from "@/lib/invoices";
import { invoiceRecipientSchema } from "@/lib/validation";

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireModule("INVOICES");
    const { id } = await params;
    const parsed = invoiceRecipientSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new ApiError(400, issue.path.length ? issue.message : "Bitte nur gültige Empfängerdaten übermitteln.");
    }
    return NextResponse.json(await correctInvoiceRecipient(id, parsed.data, session.user.id));
  } catch (error) {
    return handleApiError(error);
  }
}
