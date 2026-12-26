import { skontoAmount, skontoDeadline, openAmount } from "@/lib/payment-amounts";
import PDFDocument from "pdfkit";
import QRCode from "qrcode";
import { TAX_NOTES } from "@/lib/invoices";
import { invoiceIssuer, invoiceTaxBreakdown, type InvoiceIssuer } from "@/lib/invoice-snapshot";
import { formatTaxRate } from "@/lib/format";
import { renderPdfLineDescription } from "@/lib/pdf-line-description";
import { renderPdfMetaRows } from "@/lib/pdf-meta";
import type { Prisma, CompanySettings } from "@/lib/generated/prisma/client";

type InvoiceWithLines = Prisma.InvoiceGetPayload<{ include: { lines: true; customer: true } }>;

const eur = new Intl.NumberFormat("de-AT", { style: "currency", currency: "EUR" });
const dateFmt = new Intl.DateTimeFormat("de-AT", { dateStyle: "medium" });
const num = (d: Prisma.Decimal | number) => Number(d);

// EPC069-12 ("GiroCode"): SEPA-Überweisungsdaten als QR-Code, von den meisten Banking-Apps lesbar.
function buildGiroCodeData(settings: InvoiceIssuer, invoice: InvoiceWithLines): string {
  const amount = num(invoice.grossTotal).toFixed(2);
  return [
    "BCD",
    "002",
    "1",
    "SCT",
    settings.bic ?? "",
    settings.name.slice(0, 70),
    settings.iban.replace(/\s/g, ""),
    `EUR${amount}`,
    "",
    "",
    invoice.number ?? "",
  ].join("\n");
}

async function renderGiroCodePng(settings: InvoiceIssuer, invoice: InvoiceWithLines): Promise<Buffer> {
  return QRCode.toBuffer(buildGiroCodeData(settings, invoice), {
    type: "png",
    errorCorrectionLevel: "M",
    margin: 1,
    width: 240,
  });
}

export async function renderInvoicePdf(
  invoice: InvoiceWithLines,
  companySettings: CompanySettings,
): Promise<Buffer> {
  const settings = invoiceIssuer(companySettings, invoice.issuerSnapshot);
  const showGiroCode = invoice.type === "INVOICE" && Boolean(settings.iban) && num(invoice.grossTotal) > 0;
  const giroCodePng = showGiroCode ? await renderGiroCodePng(settings, invoice) : null;

  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margins: { top: 50, bottom: 60, left: 55, right: 55 } });
    const chunks: Buffer[] = [];
    doc.on("data", (c) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    const pageWidth = doc.page.width - 110;

    // Kopf: Firma
    doc.fontSize(16).font("Helvetica-Bold").text(settings.name || "—");
    doc.fontSize(9).font("Helvetica").fillColor("#444444");
    doc.text(`${settings.street}, ${settings.zip} ${settings.city}, ${settings.country}`);
    const contact = [settings.uid && `UID: ${settings.uid}`, settings.email, settings.phone]
      .filter(Boolean)
      .join("  ·  ");
    if (contact) doc.text(contact);
    doc.fillColor("#000000");

    // Empfänger
    const recipientX = 55;
    const recipientWidth = 245;
    doc.moveDown(2.5);
    doc.fontSize(8).fillColor("#888888")
      .text(`${settings.name} · ${settings.street} · ${settings.zip} ${settings.city}`, { width: recipientWidth });
    doc.fillColor("#000000").fontSize(11).moveDown(0.4);
    const recipientY = doc.y;
    doc.font("Helvetica-Bold").text(invoice.customerName, recipientX, recipientY, { width: recipientWidth });
    doc.font("Helvetica").text(invoice.customerAddress, recipientX, doc.y, { width: recipientWidth });
    if (invoice.customerUid) doc.text(`UID: ${invoice.customerUid}`, recipientX, doc.y, { width: recipientWidth });
    const recipientBottom = doc.y;

    // Meta rechts
    const metaY = recipientY;
    doc.fontSize(10);
    const meta: [string, string][] = [
      ["Rechnungsnummer:", invoice.number ?? "ENTWURF"],
      ["Rechnungsdatum:", dateFmt.format(invoice.issueDate)],
      ["Fällig am:", dateFmt.format(invoice.dueDate)],
    ];
    if (invoice.recipientCorrectedAt) {
      meta.push([`Berichtigung ${invoice.recipientRevision} vom:`, dateFmt.format(invoice.recipientCorrectedAt)]);
    }
    if (invoice.servicePeriodStart && invoice.servicePeriodEnd) {
      meta.push([
        "Leistungszeitraum:",
        `${dateFmt.format(invoice.servicePeriodStart)} – ${dateFmt.format(invoice.servicePeriodEnd)}`,
      ]);
    }
    if (invoice.deliveryDate) {
      meta.push(["Lieferdatum:", dateFmt.format(invoice.deliveryDate)]);
    }
    const metaBottom = renderPdfMetaRows(doc, meta, { y: metaY });

    // Titel
    const docTitle = invoice.type === "CREDIT_NOTE" ? "Stornorechnung" : "Rechnung";
    doc.text("", 55, Math.max(recipientBottom, metaBottom) + 30);
    doc.fontSize(14).font("Helvetica-Bold").text(`${docTitle} ${invoice.number ?? "(Entwurf)"}`);
    doc.moveDown(0.8);

    // Tabelle
    const cols = { pos: 55, desc: 80, qty: 320, price: 385, tax: 455, net: 490 };
    const tableTop = doc.y;
    doc.fontSize(9).font("Helvetica-Bold").fillColor("#666666");
    doc.text("Pos", cols.pos, tableTop);
    doc.text("Bezeichnung", cols.desc, tableTop);
    doc.text("Menge", cols.qty, tableTop, { width: 60, align: "right" });
    doc.text("Einzelpreis", cols.price, tableTop, { width: 65, align: "right" });
    doc.text("USt", cols.tax, tableTop, { width: 30, align: "right" });
    doc.text("Netto", cols.net, tableTop, { width: 65, align: "right" });
    doc.fillColor("#000000").font("Helvetica");
    doc.moveTo(55, doc.y + 3).lineTo(55 + pageWidth, doc.y + 3).strokeColor("#cccccc").stroke();
    doc.moveDown(0.6);

    const taxBreakdown = invoiceTaxBreakdown(invoice);

    for (const line of invoice.lines) {
      const rowY = doc.y;
      const qty = num(line.quantity);
      doc.text(String(line.position), cols.pos, rowY);
      // Render the fixed columns first. The description can span pages, and
      // coordinates used after that automatic page break would target the new
      // page instead of the page where the position starts.
      doc.text(`${qty % 1 === 0 ? qty : qty.toFixed(2)} ${line.unit}`, cols.qty, rowY, { width: 60, align: "right" });
      doc.text(eur.format(num(line.unitPrice)), cols.price, rowY, { width: 65, align: "right" });
      doc.text(formatTaxRate(line.taxRate, invoice.taxTreatment), cols.tax, rowY, { width: 30, align: "right" });
      doc.text(eur.format(num(line.lineNet)), cols.net, rowY, { width: 65, align: "right" });
      const rowBottom = renderPdfLineDescription(doc, line.description, cols.desc, rowY, 230);
      doc.y = Math.max(doc.y, rowBottom) + 4;
    }

    doc.moveTo(320, doc.y + 4).lineTo(55 + pageWidth, doc.y + 4).strokeColor("#cccccc").stroke();
    doc.moveDown(0.8);

    // Summen
    const sumRow = (label: string, value: string, bold = false) => {
      const rowY = doc.y;
      doc.font(bold ? "Helvetica-Bold" : "Helvetica");
      doc.text(label, 320, rowY, { width: 160 });
      doc.text(value, 490, rowY, { width: 65, align: "right" });
      doc.moveDown(0.35);
    };
    sumRow("Nettobetrag", eur.format(num(invoice.netTotal)));
    if (!taxBreakdown) sumRow("USt gesamt", eur.format(num(invoice.taxTotal)));
    for (const t of taxBreakdown ?? []) {
      sumRow(`zzgl. ${t.rate}% USt auf ${eur.format(t.net)}`, eur.format(t.tax));
    }
    doc.moveDown(0.2);
    sumRow("Rechnungsbetrag", eur.format(num(invoice.grossTotal)), true);
    doc.font("Helvetica");

    // Steuerhinweis
    if (invoice.taxTreatment !== "STANDARD") {
      doc.moveDown(1);
      doc.fontSize(9).fillColor("#444444")
        .text(TAX_NOTES[invoice.taxTreatment], 55, doc.y, { width: pageWidth });
      doc.fillColor("#000000").fontSize(10);
    }

    // Notizen
    if (invoice.notes) {
      doc.moveDown(1);
      doc.fontSize(9).text(invoice.notes, 55, doc.y, { width: pageWidth });
      doc.fontSize(10);
    }

    // Zahlungsinfo
    doc.moveDown(1.5);
    doc.fontSize(10).text(
      invoice.type === "CREDIT_NOTE"
        ? "Der Betrag wird gutgeschrieben bzw. mit offenen Forderungen verrechnet."
        : `Zahlbar ohne Abzug bis ${dateFmt.format(invoice.dueDate)}.`,
      55,
      doc.y,
      { width: pageWidth },
    );
    if (invoice.type === "INVOICE" && invoice.skontoPercent > 0 && invoice.skontoDays > 0) {
      const skonto = skontoAmount(invoice);
      const deadline = skontoDeadline(invoice)!;
      const payable = openAmount({ grossTotal: invoice.grossTotal, paidTotal: 0, skontoGranted: skonto });
      doc.fontSize(9).fillColor("#444444").text(
        `Bei Zahlung bis ${dateFmt.format(deadline)} gewähren wir ${invoice.skontoPercent}% Skonto (${eur.format(skonto)}) — Zahlbetrag ${eur.format(payable)}.`,
        55,
        doc.y,
        { width: pageWidth },
      );
      doc.fillColor("#000000").fontSize(10);
    }
    if (settings.iban) {
      const bank = [
        settings.bankName && `Bank: ${settings.bankName}`,
        `IBAN: ${settings.iban}`,
        settings.bic && `BIC: ${settings.bic}`,
      ]
        .filter(Boolean)
        .join("  ·  ");
      const textWidth = pageWidth - (giroCodePng ? 100 : 0);
      doc.fontSize(9).fillColor("#444444").text(bank, { width: textWidth });
      if (invoice.number) {
        doc.text(`Verwendungszweck: ${invoice.number}`, { width: textWidth });
      }
      doc.fillColor("#000000");

      if (giroCodePng) {
        const qrSize = 80;
        const qrY = Math.min(doc.y - 15, doc.page.height - doc.page.margins.bottom - qrSize);
        doc.image(giroCodePng, 55 + pageWidth - qrSize, qrY, { width: qrSize, height: qrSize });
        doc.fontSize(7).fillColor("#888888").text("Zahlen per Banking-App", 55 + pageWidth - qrSize, qrY + qrSize + 2, {
          width: qrSize,
          align: "center",
        });
        doc.fillColor("#000000").fontSize(10);
      }
    }

    doc.end();
  });
}
