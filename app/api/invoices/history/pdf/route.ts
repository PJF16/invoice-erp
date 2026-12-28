import { ApiError, handleApiError, requireModule } from "@/lib/api-helpers";
import { prisma } from "@/lib/prisma";

export async function GET(request: Request) {
  try {
    await requireModule("INVOICES");
    const number = new URL(request.url).searchParams.get("number") ?? "";
    const doc = await prisma.sumUpDocument.findUnique({
      where: { number },
      select: { pdf: true, pdfName: true },
    });
    if (!doc?.pdf) throw new ApiError(404, "PDF fehlt.");
    return new Response(new Uint8Array(doc.pdf), {
      headers: {
        "Content-Type": "application/pdf",
        "Cache-Control": "private, no-store",
        "Content-Disposition":
          "attachment; filename*=UTF-8''" +
          encodeURIComponent(doc.pdfName ?? "Beleg.pdf"),
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    return handleApiError(error);
  }
}
