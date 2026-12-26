import { NextResponse, type NextRequest } from "next/server";
import { requireModule, handleApiError } from "@/lib/api-helpers";
import { reminderReviewSchema } from "@/lib/validation";
import { reviewReminder, sendReminderEmail } from "@/lib/reminders";

export async function POST(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    await requireModule("INVOICES");
    const { id } = await params;
    const invoice = await sendReminderEmail(id);
    return NextResponse.json(invoice);
  } catch (error) {
    return handleApiError(error);
  }
}

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireModule("INVOICES");
    const parsed = reminderReviewSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "Bitte Versand und Prüfergebnis angeben" }, { status: 400 });
    const { id } = await params;
    return NextResponse.json(await reviewReminder(id, parsed.data.eventId, parsed.data.accepted, session.user.id));
  } catch (error) {
    return handleApiError(error);
  }
}
