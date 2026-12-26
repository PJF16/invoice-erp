-- Eine belegte Mahnstufe bleibt auch bei einem Prozessabbruch reserviert.
ALTER TABLE "MailEvent" ADD COLUMN "reminderStage" INTEGER;
CREATE UNIQUE INDEX "MailEvent_invoiceId_reminderStage_key" ON "MailEvent"("invoiceId", "reminderStage");

UPDATE "Invoice" SET "status" = 'PAID', "paidAt" = "issueDate"
WHERE "type" = 'INVOICE' AND "number" IS NOT NULL AND "status" IN ('OPEN', 'SENT') AND "grossTotal" = 0;
