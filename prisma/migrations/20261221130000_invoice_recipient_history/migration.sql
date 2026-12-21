ALTER TABLE "Invoice"
  ADD COLUMN "recipientRevision" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "recipientCorrectedAt" TIMESTAMP(3);

CREATE TABLE "InvoiceRecipientHistory" (
  "invoiceId" TEXT NOT NULL REFERENCES "Invoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "revision" INTEGER NOT NULL,
  "customerName" TEXT NOT NULL,
  "customerAddress" TEXT NOT NULL,
  "customerUid" TEXT,
  "vatVerificationId" TEXT,
  "uidCheckOverrideReason" TEXT,
  "changedAt" TIMESTAMP(3) NOT NULL,
  "changedById" TEXT NOT NULL,
  PRIMARY KEY ("invoiceId", "revision")
);
