ALTER TABLE "BankTransaction" ADD COLUMN "csvFingerprint" TEXT, ADD COLUMN "csvSnapshot" JSONB;
CREATE UNIQUE INDEX "BankTransaction_csvFingerprint_key" ON "BankTransaction"("csvFingerprint");
