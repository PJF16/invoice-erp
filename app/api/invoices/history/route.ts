import { createHash, randomUUID } from "node:crypto";
import {
  ApiError,
  handleApiError,
  requireAdmin,
  requireModule,
} from "@/lib/api-helpers";
import { prisma } from "@/lib/prisma";
import { archivePaymentSchema } from "@/lib/validation";
import { parseSumUp } from "@/lib/sumup";

export async function POST(request: Request) {
  try {
    const { user } = await requireAdmin();
    if (Number(request.headers.get("content-length")) > 25_000_000)
      throw new ApiError(413, "Maximal 25 MB je Import.");
    const form = await request.formData();
    const files = form.getAll("files").filter((f) => f instanceof File);
    if (!files.length || files.reduce((n, f) => n + f.size, 0) > 25_000_000)
      throw new ApiError(400, "Bitte Dateien bis insgesamt 25 MB auswählen.");
    const sheets: Uint8Array[] = [];
    const pdfs = new Map<
      string,
      { pdf: Uint8Array<ArrayBuffer>; pdfName: string }
    >();
    const hash = createHash("sha256");
    for (const file of files) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      hash.update(JSON.stringify([file.name, file.size])).update(bytes);
      if (/\.xlsx$/i.test(file.name)) sheets.push(bytes);
      else {
        const match =
          /^(?:Rechnung|Gutschrift)\s+(\d+|CN-\d+-\d+)(?:-.*)?\.pdf$/i.exec(
            file.name,
          );
        if (
          !match ||
          Buffer.from(bytes.slice(0, 5)).toString() !== "%PDF-" ||
          pdfs.has(match[1])
        )
          throw new ApiError(
            400,
            "Erwartet werden SumUp-XLSX oder eindeutige PDFs wie Rechnung 20260107-Kunde.pdf.",
          );
        pdfs.set(match[1], { pdf: bytes, pdfName: file.name });
      }
    }
    let parsed;
    try {
      parsed = sheets.length
        ? parseSumUp(sheets)
        : { documents: [], unmatched: 0, expenses: 0 };
    } catch (error) {
      throw new ApiError(
        400,
        "Excel-Import fehlgeschlagen. " +
          (error instanceof Error ? error.message : "Datei prüfen."),
      );
    }
    const { documents, unmatched, expenses } = parsed;
    const numbers = [
      ...new Set([...documents.map((d) => d.number), ...pdfs.keys()]),
    ];
    const [existing, native] = await Promise.all([
      prisma.sumUpDocument.findMany({
        where: { number: { in: numbers } },
        select: {
          number: true,
          pdfName: true,
          issueDate: true,
          grossTotal: true,
          customerName: true,
          sourceStatus: true,
          netTotal: true,
        },
      }),
      prisma.invoice.findMany({
        where: { number: { in: numbers } },
        select: { number: true },
      }),
    ]);
    if (native.length)
      throw new ApiError(
        409,
        "Nummer bereits im ERP: " + native.map((i) => i.number).join(", "),
      );
    const known = new Map(existing.map((d) => [d.number, d]));
    const fresh = documents.filter((d) => {
      const old = known.get(d.number);
      if (
        old &&
        (+old.issueDate !== +d.issueDate ||
          Number(old.grossTotal) !== d.grossTotal ||
          Number(old.netTotal) !== d.netTotal ||
          old.customerName !== d.customerName ||
          old.sourceStatus !== d.sourceStatus)
      )
        throw new ApiError(409, "Abweichender Archivbeleg: " + d.number);
      return !old;
    });
    const newNumbers = new Set(fresh.map((d) => d.number));
    const attachments: {
      number: string;
      pdf: Uint8Array<ArrayBuffer>;
      pdfName: string;
    }[] = [];
    for (const [number, data] of pdfs) {
      if (!known.has(number) && !newNumbers.has(number))
        throw new ApiError(400, "Kein Archivbeleg für " + data.pdfName);
      if (!known.get(number)?.pdfName) attachments.push({ number, ...data });
    }
    const active = fresh.filter(
      (d) => !["CANCELED", "CREDIT"].includes(d.status),
    );
    const summary = {
      invoices: fresh.filter((d) => d.status !== "CREDIT").length,
      credits: fresh.filter((d) => d.status === "CREDIT").length,
      unknown: fresh.filter((d) => d.status === "UNKNOWN").length,
      canceled: fresh.filter((d) => d.status === "CANCELED").length,
      net: active.reduce((n, d) => n + Math.round(d.netTotal * 100), 0) / 100,
      skipped: documents.length - fresh.length,
      unmatched,
      expenses,
      pdfs: attachments.map((a) => a.number),
      skippedPdfs: pdfs.size - attachments.length,
    };
    const token = hash
      .update(JSON.stringify([summary, [...newNumbers]]))
      .digest("hex");
    if (!form.has("confirm")) return Response.json({ summary, token });
    if (form.get("confirm") !== token)
      throw new ApiError(409, "Daten geändert. Bitte Vorschau erneuern.");
    const batch = randomUUID();
    await prisma.$transaction(async (tx) => {
      if (fresh.length)
        await tx.sumUpDocument.createMany({
          data: fresh.map((d) => ({
            ...d,
            importedBy: user.id,
            batch,
            ...pdfs.get(d.number),
          })),
        });
      for (const { number, ...data } of attachments) {
        if (!newNumbers.has(number))
          await tx.sumUpDocument.update({
            where: { number, pdfName: null },
            data,
            select: { number: true },
          });
      }
    });
    return Response.json({ summary });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function PATCH(request: Request) {
  try {
    const { user } = await requireModule("INVOICES");
    const result = archivePaymentSchema.safeParse(
      await request.json().catch(() => null),
    );
    if (!result.success)
      throw new ApiError(400, "Bitte Zahlungsstatus und Datum prüfen.");
    const { number, revision, status, paidOn } = result.data;
    const changed = await prisma.sumUpDocument.updateMany({
      where: { number, revision, status: { notIn: ["CREDIT", "CANCELED"] } },
      data: {
        status,
        paidOn: paidOn ? new Date(paidOn) : null,
        changedBy: user.id,
        revision: { increment: 1 },
      },
    });
    if (!changed.count)
      throw new ApiError(
        409,
        "Beleg gesperrt oder bereits geändert. Bitte neu laden.",
      );
    return Response.json({ ok: true });
  } catch (error) {
    return handleApiError(error);
  }
}
