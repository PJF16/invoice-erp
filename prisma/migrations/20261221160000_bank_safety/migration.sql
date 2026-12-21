ALTER TABLE "Payment" ALTER COLUMN "userId" DROP NOT NULL,
  ADD COLUMN "automatic" BOOLEAN NOT NULL DEFAULT false;
UPDATE "Payment" SET "automatic" = true WHERE "bankTransactionId" IS NOT NULL AND "note" LIKE 'Automatisch abgeglichen über %';
ALTER TABLE "BankTransaction" ALTER COLUMN "importedById" DROP NOT NULL,
  ADD COLUMN "revision" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "reviewReason" TEXT,
  ADD COLUMN "reviewInvoiceIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "reviewedAt" TIMESTAMP(3),
  ADD COLUMN "reviewedById" TEXT;
ALTER TABLE "BankSyncCursor" ADD COLUMN "historyFrom" DATE;
